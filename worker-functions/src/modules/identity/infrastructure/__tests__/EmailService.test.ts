/**
 * EmailService.test.ts
 *
 * Unit tests for the SendGrid-backed transactional email service.
 *
 * Scenarios:
 * 1. sendInvitationEmail — calls sgMail.send with correct to/from/subject
 * 2. sendInvitationEmail — HTML contains the invite link + CTA
 * 3. sendInvitationEmail — HTML contains the recipient's name
 * 4. sendPasswordResetEmail — calls sgMail.send with correct to/from/subject
 * 5. sendPasswordResetEmail — HTML contains the reset link + CTA
 * 6. EMAIL_FROM env var is respected
 * 7. EMAIL_FROM falls back to enlite@enlite.health when unset
 * 8. SENDGRID_API_KEY is passed to sgMail.setApiKey on construction
 * 9. Propagates SendGrid errors (caller decides how to handle)
 *
 * ⚠️ GUARD DE ENVIO (17/08/2026): o serviço agora RECUSA enviar quando
 * `NODE_ENV=test` ou quando falta `SENDGRID_API_KEY` — achado em revisão, com
 * requisição real medida saindo do e2e para `api.sendgrid.com`. Como o jest
 * roda com `NODE_ENV=test`, os casos que exercitam o ENVIO precisam declarar
 * explicitamente que não estão em teste (`envDeProducao()`); os dois casos no
 * fim do arquivo provam o guard em si. Sem essa distinção o arquivo estaria
 * testando o guard sem querer, e ninguém veria o HTML de novo.
 */

const mockSend = jest.fn();
const mockSetApiKey = jest.fn();

jest.mock('@sendgrid/mail', () => ({
  __esModule: true,
  default: {
    send: (...args: unknown[]) => mockSend(...args),
    setApiKey: (...args: unknown[]) => mockSetApiKey(...args),
  },
}));

jest.mock('@shared/logging', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
  loggingAls: { getStore: () => undefined },
}));

import { EmailChannelUnavailableError, EmailService } from '../EmailService';

const NODE_ENV_ORIGINAL = process.env.NODE_ENV;

/**
 * O jest roda com `NODE_ENV=test` e o guard recusa envio nesse ambiente. Quem
 * quer exercitar o ENVIO precisa dizer que não é teste — e o par com chave
 * presente é o estado de produção.
 */
function envDeProducao(): void {
  process.env.NODE_ENV = 'production';
  process.env.SENDGRID_API_KEY = 'SG.test-key';
}

describe('EmailService', () => {
  beforeEach(() => {
    mockSend.mockReset();
    mockSetApiKey.mockReset();
    mockSend.mockResolvedValue([{ statusCode: 202, headers: { 'x-message-id': 'msg-test' } }]);
    delete process.env.EMAIL_FROM;
    delete process.env.SENDGRID_API_KEY;
    envDeProducao();
  });

  afterAll(() => {
    process.env.NODE_ENV = NODE_ENV_ORIGINAL;
  });

  describe('construction', () => {
    it('calls sgMail.setApiKey when SENDGRID_API_KEY is set', () => {
      process.env.SENDGRID_API_KEY = 'SG.test-key';
      new EmailService();
      expect(mockSetApiKey).toHaveBeenCalledWith('SG.test-key');
    });

    it('does NOT call sgMail.setApiKey when SENDGRID_API_KEY is unset', () => {
      // O `envDeProducao()` do beforeEach SETA a chave — este caso precisa tirá-la.
      delete process.env.SENDGRID_API_KEY;
      new EmailService();
      expect(mockSetApiKey).not.toHaveBeenCalled();
    });
  });

  describe('sendInvitationEmail', () => {
    it('calls sgMail.send with correct to/from/subject', async () => {
      process.env.EMAIL_FROM = 'custom-from@enlite.health';
      const service = new EmailService();
      await service.sendInvitationEmail('new-admin@enlite.health', 'Ana', 'https://firebase.link/abc');

      expect(mockSend).toHaveBeenCalledTimes(1);
      const call = mockSend.mock.calls[0][0];
      expect(call.to).toBe('new-admin@enlite.health');
      expect(call.from).toEqual({ email: 'custom-from@enlite.health', name: 'Enlite' });
      expect(call.subject).toBe('Fuiste invitado a Enlite — Definí tu contraseña');
    });

    it('HTML contains invite link and CTA button', async () => {
      const service = new EmailService();
      await service.sendInvitationEmail('x@test.com', 'Ana', 'https://firebase.link/invite-xyz');

      const html = mockSend.mock.calls[0][0].html as string;
      expect(html).toContain('https://firebase.link/invite-xyz');
      expect(html).toContain('Definir contraseña');
    });

    it('HTML contains recipient name', async () => {
      const service = new EmailService();
      await service.sendInvitationEmail('x@test.com', 'Juan Pérez', 'https://link');

      const html = mockSend.mock.calls[0][0].html as string;
      expect(html).toContain('Juan Pérez');
    });
  });

  describe('sendHtmlReport (spec 112)', () => {
    it('envia o HTML pronto, com o assunto dado, do remetente padrão', async () => {
      await new EmailService().sendHtmlReport('marcel@example.test', 'Enquadres — semana 29/11 a 05/12 · 3 convocados', '<p>3</p>');
      expect(mockSend).toHaveBeenCalledTimes(1);
      expect(mockSend.mock.calls[0][0]).toEqual({
        to: 'marcel@example.test',
        from: { email: 'enlite@enlite.health', name: 'Enlite' },
        subject: 'Enquadres — semana 29/11 a 05/12 · 3 convocados',
        html: '<p>3</p>',
      });
    });

    it('em NODE_ENV=test não chama o SDK e lança o erro tipado', async () => {
      process.env.NODE_ENV = 'test';
      await expect(new EmailService().sendHtmlReport('marcel@example.test', 's', '<p>x</p>')).rejects.toBeInstanceOf(EmailChannelUnavailableError);
      expect(mockSend).not.toHaveBeenCalled();
    });
  });

  describe('sendPasswordResetEmail', () => {
    it('calls sgMail.send with correct to/from/subject', async () => {
      const service = new EmailService();
      await service.sendPasswordResetEmail('admin@enlite.health', 'Carlos', 'https://firebase.link/reset');

      expect(mockSend).toHaveBeenCalledTimes(1);
      const call = mockSend.mock.calls[0][0];
      expect(call.to).toBe('admin@enlite.health');
      expect(call.from).toEqual({ email: 'enlite@enlite.health', name: 'Enlite' });
      expect(call.subject).toBe('Restablecimiento de contraseña - Enlite');
    });

    it('HTML contains reset link and CTA button', async () => {
      const service = new EmailService();
      await service.sendPasswordResetEmail('x@test.com', 'Carlos', 'https://firebase.link/reset-abc');

      const html = mockSend.mock.calls[0][0].html as string;
      expect(html).toContain('https://firebase.link/reset-abc');
      expect(html).toContain('Restablecer contraseña');
    });
  });

  describe('EMAIL_FROM fallback', () => {
    it('uses enlite@enlite.health when EMAIL_FROM is not set', async () => {
      delete process.env.EMAIL_FROM;
      const service = new EmailService();
      await service.sendInvitationEmail('x@test.com', 'Ana', 'https://link');

      expect(mockSend.mock.calls[0][0].from).toEqual({
        email: 'enlite@enlite.health',
        name: 'Enlite',
      });
    });
  });

  describe('error propagation', () => {
    it('throws when SendGrid rejects', async () => {
      mockSend.mockRejectedValueOnce(new Error('401 Unauthorized'));
      const service = new EmailService();

      await expect(
        service.sendInvitationEmail('x@test.com', 'Ana', 'https://link'),
      ).rejects.toThrow('401 Unauthorized');
    });
  });
});

describe('EmailService — guard de envio (teste nunca toca canal real)', () => {
  beforeEach(() => {
    mockSend.mockReset();
    mockSend.mockResolvedValue([{ statusCode: 202, headers: {} }]);
  });
  afterAll(() => {
    process.env.NODE_ENV = NODE_ENV_ORIGINAL;
  });

  it('em NODE_ENV=test NÃO chama o SDK — nem com a chave presente', async () => {
    process.env.NODE_ENV = 'test';
    process.env.SENDGRID_API_KEY = 'SG.chave-de-verdade-exportada-no-shell';

    await expect(
      new EmailService().sendInvitationEmail('alguem@enlite.health', 'Ana', 'https://x/y'),
    ).rejects.toThrow(EmailChannelUnavailableError);

    expect(mockSend).not.toHaveBeenCalled();
  });

  it('sem SENDGRID_API_KEY NÃO chama o SDK (ele tentaria assim mesmo)', async () => {
    process.env.NODE_ENV = 'production';
    delete process.env.SENDGRID_API_KEY;

    await expect(
      new EmailService().sendAccountLinkedNotice('alguem@enlite.health', { undoUrl: 'https://x/undo' }),
    ).rejects.toMatchObject({ motivo: 'sem SENDGRID_API_KEY' });

    expect(mockSend).not.toHaveBeenCalled();
  });

  // A propriedade que importa para a TRILHA: quem chama distingue "não havia
  // canal" de "o SendGrid recusou", e registra o skip nos dois casos.
  it('o erro é TIPADO — a trilha não confunde canal ausente com falha do SendGrid', async () => {
    process.env.NODE_ENV = 'test';
    await expect(
      new EmailService().sendAccountLinkedNotice('alguem@enlite.health', { undoUrl: 'https://x' }),
    ).rejects.toBeInstanceOf(EmailChannelUnavailableError);
  });

  describe('sendItineraryUncoveredShiftsDigest (spec 069 F4)', () => {
    const items = [
      { patientId: 'p-1', patientName: 'Ana <b>Gómez</b>', serviceId: 's-1', serviceCode: 'AT', shifts: 2, firstDate: '2026-11-02' },
      { patientId: 'p-2', patientName: 'Beto "Díaz"', serviceId: 's-2', serviceCode: 'FA', shifts: 1, firstDate: '2026-11-04' },
    ];

    it('envia por sgMail com assunto (total de turnos × horizonte), link da aba do serviço e nome ESCAPADO; nada clínico', async () => {
      envDeProducao(); // exercita o ENVIO: o SDK é o dublê `mockSend` (nenhuma requisição real)
      await new EmailService().sendItineraryUncoveredShiftsDigest('qa.x@enlite.test', items, '2026-11-02', 7);
      const msg = mockSend.mock.calls[0][0];
      expect(msg.to).toBe('qa.x@enlite.test');
      expect(msg.subject).toBe('Turnos sin cubrir: 3 en los próximos 7 días');
      expect(msg.html).toContain('https://app.enlite.health/admin/patients/p-1?tab=itinerary&serviceId=s-1');
      expect(msg.html).toContain('Ana &lt;b&gt;Gómez&lt;/b&gt;');
      expect(msg.html).toContain('Beto &quot;Díaz&quot;');
      expect(msg.html).not.toContain('<b>Gómez</b>');
    });

    it('T411 trava de canal: em NODE_ENV=test (mesmo com chave exportada) NÃO chama o SDK e lança o erro tipado ("ambiente de teste")', async () => {
      process.env.NODE_ENV = 'test';
      process.env.SENDGRID_API_KEY = 'SG.chave-de-verdade-exportada-no-shell';
      await expect(new EmailService().sendItineraryUncoveredShiftsDigest('qa.x@enlite.test', items, '2026-11-02', 7)).rejects.toMatchObject({
        name: 'EmailChannelUnavailableError',
        motivo: 'ambiente de teste',
      });
      expect(mockSend).not.toHaveBeenCalled();
    });

    it('sem SENDGRID_API_KEY também não chama o SDK (motivo "sem SENDGRID_API_KEY")', async () => {
      process.env.NODE_ENV = 'production';
      delete process.env.SENDGRID_API_KEY;
      await expect(new EmailService().sendItineraryUncoveredShiftsDigest('qa.x@enlite.test', items, '2026-11-02', 7)).rejects.toMatchObject({ motivo: 'sem SENDGRID_API_KEY' });
      expect(mockSend).not.toHaveBeenCalled();
    });
  });

  describe('sendCoordinationAlert (emenda 077 §5.5)', () => {
    const base = { onDate: '2026-11-02', time: '18:00' };
    const PROIBIDOS = /Ana|Gómez|Calle|Av\./;

    it('em NODE_ENV=test (mesmo com chave) NÃO chama o SDK e lança o erro tipado "ambiente de teste"', async () => {
      process.env.NODE_ENV = 'test';
      process.env.SENDGRID_API_KEY = 'SG.chave-de-verdade-exportada-no-shell';
      await expect(new EmailService().sendCoordinationAlert('c@enlite.test', { kind: 'PRESENCE_OPEN_4H', ...base })).rejects.toMatchObject({ motivo: 'ambiente de teste' });
      expect(mockSend).not.toHaveBeenCalled();
    });

    it('sem SENDGRID_API_KEY NÃO chama o SDK (motivo "sem SENDGRID_API_KEY")', async () => {
      process.env.NODE_ENV = 'production';
      delete process.env.SENDGRID_API_KEY;
      await expect(new EmailService().sendCoordinationAlert('c@enlite.test', { kind: 'CHECK_IN_REFUSED_NO_ENTRY', ...base })).rejects.toMatchObject({ motivo: 'sem SENDGRID_API_KEY' });
      expect(mockSend).not.toHaveBeenCalled();
    });

    it('falha do SendGrid propaga (o canal a converte em FAILED)', async () => {
      envDeProducao();
      mockSend.mockRejectedValueOnce(new Error('boom'));
      await expect(new EmailService().sendCoordinationAlert('c@enlite.test', { kind: 'PRESENCE_OPEN_4H', ...base })).rejects.toThrow('boom');
    });

    it('AR: espanhol nos dois tipos, só tipo + data + hora + link; sem nome/endereço', async () => {
      envDeProducao();
      await new EmailService().sendCoordinationAlert('c@enlite.test', { kind: 'PRESENCE_OPEN_4H', country: 'AR', ...base });
      await new EmailService().sendCoordinationAlert('c@enlite.test', { kind: 'CHECK_IN_REFUSED_NO_ENTRY', country: 'AR', ...base });
      const [open, refused] = mockSend.mock.calls.map((c) => c[0]);
      expect(open.to).toBe('c@enlite.test');
      expect(open.subject).toBe('Turno sin salida registrada');
      expect(open.html).toContain('(2026-11-02, 18:00) y no hay salida registrada');
      expect(open.html).toContain('Abrir la cola de revisión');
      expect(open.html).toContain('https://app.enlite.health/admin/presencia/revision');
      expect(refused.subject).toBe('Entrada rechazada en un turno');
      expect(refused.html).toContain('un turno del 2026-11-02, 18:00');
      expect(open.html).not.toMatch(PROIBIDOS);
      expect(refused.html).not.toMatch(PROIBIDOS);
    });

    it('BR: português (minúsculas aceitas) nos dois tipos, mesmos dados, sem texto em espanhol', async () => {
      envDeProducao();
      await new EmailService().sendCoordinationAlert('c@enlite.test', { kind: 'PRESENCE_OPEN_4H', country: 'br', ...base });
      await new EmailService().sendCoordinationAlert('c@enlite.test', { kind: 'CHECK_IN_REFUSED_NO_ENTRY', country: 'BR', ...base });
      const [open, refused] = mockSend.mock.calls.map((c) => c[0]);
      expect(open.subject).toBe('Turno sem saída registrada');
      expect(open.html).toContain('(2026-11-02, 18:00) e não há saída registrada');
      expect(open.html).toContain('Abrir a fila de revisão');
      expect(refused.subject).toBe('Entrada recusada em um turno');
      expect(refused.html).toContain('um turno de 2026-11-02, 18:00');
      expect(open.html).not.toContain('Abrir la cola');
      expect(open.html).toContain('https://app.enlite.health/admin/presencia/revision');
    });

    it('DAILY_REPORT_PENDING: espanhol (AR) e português (BR), só tipo + data + hora + URL BASE do painel; sem nome, sem id de paciente, sem link da fila', async () => {
      envDeProducao();
      const PACIENTE = '55555555-5555-4555-8555-555555555555';
      await new EmailService().sendCoordinationAlert('c@enlite.test', { kind: 'DAILY_REPORT_PENDING', country: 'AR', ...base });
      await new EmailService().sendCoordinationAlert('c@enlite.test', { kind: 'DAILY_REPORT_PENDING', country: 'BR', ...base });
      const [ar, br] = mockSend.mock.calls.map((c) => c[0]);
      expect(ar.subject).toBe('Informe de guardia pendiente');
      expect(ar.html).toContain('(2026-11-02, 18:00) sigue sin enviarse 4 horas después de la salida del prestador');
      expect(br.subject).toBe('Informe da guarda pendente');
      expect(br.html).toContain('segue sem envio 4 horas depois da saída do prestador');
      for (const m of [ar, br]) {
        expect(m.html).toContain('href="https://app.enlite.health"');
        expect(m.html).not.toContain('/admin/');
        expect(m.html).not.toMatch(/patient|paciente\/|[0-9a-f]{8}-[0-9a-f]{4}-/i);
        expect(m.html).not.toContain(PACIENTE);
        expect(m.html).not.toMatch(PROIBIDOS);
      }
      expect((ar.html.match(/patient/gi) ?? []).length).toBe(0); // `grep -c -i patient` do corpo = 0
    });

    it('país ausente ou desconhecido cai em espanhol', async () => {
      envDeProducao();
      await new EmailService().sendCoordinationAlert('c@enlite.test', { kind: 'PRESENCE_OPEN_4H', ...base });
      await new EmailService().sendCoordinationAlert('c@enlite.test', { kind: 'PRESENCE_OPEN_4H', country: 'XX', ...base });
      expect(mockSend.mock.calls.map((c) => c[0].subject)).toEqual(['Turno sin salida registrada', 'Turno sin salida registrada']);
    });

    it('escapa data/hora no HTML', async () => {
      envDeProducao();
      await new EmailService().sendCoordinationAlert('c@enlite.test', { kind: 'PRESENCE_OPEN_4H', onDate: '<b>x</b>', time: '18:00' });
      expect(mockSend.mock.calls[0][0].html).toContain('&lt;b&gt;x&lt;/b&gt;');
    });
  });
});
