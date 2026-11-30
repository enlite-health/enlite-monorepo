/**
 * TwilioMessagingService.test.ts
 *
 * Testa o envio de mensagens WhatsApp via Twilio.
 *
 * Cenários:
 * 1. sendWhatsApp — envia free-form quando template não tem contentSid
 * 2. sendWhatsApp — envia via Content API quando template tem contentSid
 * 3. sendWhatsApp — mapeia variáveis para posicionais via Content API (contentVariables)
 * 4. sendWhatsApp — retorna fail se serviço não configurado
 * 5. sendWhatsApp — retorna fail se número inválido
 * 6. sendWhatsApp — retorna fail se template não encontrado
 * 7. sendWhatsApp — retorna fail em erro do Twilio
 * 8. sendWithContentSid — envia mensagem via Content API diretamente
 * 9. sendWithContentSid — retorna fail se serviço não configurado
 * 10. sendWithContentSid — retorna fail se número inválido
 * 11. sendWithContentSid — retorna fail em erro do Twilio
 * 12. mapToContentVariables — mapeia variáveis na ordem de aparição no body
 * 13. mapToContentVariables — ignora variáveis duplicadas no body
 * 14. mapToContentVariables — retorna string vazia para variável ausente
 * 15. interpolate — mantém placeholder se variável não fornecida
 */

import { PROVIDER_NO_RESPONSE_ERROR } from '../../domain/outboxOutcome';
import { TwilioMessagingService } from '../TwilioMessagingService';
import { classifyMessagingFailureReason } from '../../domain/messagingFailureReason';

// Mock twilio
const mockCreate = jest.fn();
jest.mock('twilio', () => {
  return jest.fn().mockImplementation(() => ({
    messages: { create: mockCreate },
  }));
});

describe('TwilioMessagingService', () => {
  let service: TwilioMessagingService;
  let mockTemplateRepo: { findBySlug: jest.Mock };

  beforeEach(() => {
    process.env.TWILIO_ACCOUNT_SID = 'ACtest';
    process.env.TWILIO_AUTH_TOKEN = 'test-token';
    process.env.TWILIO_WHATSAPP_NUMBER = '+14155238886';
    delete process.env.TWILIO_STATUS_CALLBACK_URL;

    mockTemplateRepo = {
      findBySlug: jest.fn(),
    };

    service = new TwilioMessagingService(mockTemplateRepo as any);
    mockCreate.mockReset();
  });

  afterEach(() => {
    delete process.env.TWILIO_ACCOUNT_SID;
    delete process.env.TWILIO_AUTH_TOKEN;
    delete process.env.TWILIO_WHATSAPP_NUMBER;
    jest.clearAllMocks();
  });

  // ─── sendWhatsApp ─────────────────────────────────────────────

  describe('sendWhatsApp', () => {
    it('envia free-form quando template não tem contentSid', async () => {
      mockTemplateRepo.findBySlug.mockResolvedValueOnce({
        slug: 'welcome',
        body: 'Hola {{name}}!',
        contentSid: null,
        isActive: true,
      });
      mockCreate.mockResolvedValueOnce({ sid: 'SM123', status: 'queued' });

      const result = await service.sendWhatsApp({
        to: '+5491100001111',
        templateSlug: 'welcome',
        variables: { name: 'Juan' },
      });

      expect(result.isSuccess).toBe(true);
      expect(mockCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          body: 'Hola Juan!',
          to: 'whatsapp:+5491100001111',
        }),
      );
      // Não deve ter contentSid nem contentVariables
      expect(mockCreate.mock.calls[0][0].contentSid).toBeUndefined();
      expect(mockCreate.mock.calls[0][0].contentVariables).toBeUndefined();
    });

    it('envia via Content API quando template tem contentSid', async () => {
      mockTemplateRepo.findBySlug.mockResolvedValueOnce({
        slug: 'qualified_interview_invite',
        body: 'Hola {{name}}! Elija: 1) {{option_1}} 2) {{option_2}} 3) {{option_3}}',
        contentSid: 'HXabc123',
        isActive: true,
      });
      mockCreate.mockResolvedValueOnce({ sid: 'SM456', status: 'queued' });

      const result = await service.sendWhatsApp({
        to: '+5491100001111',
        templateSlug: 'qualified_interview_invite',
        variables: { name: 'María', option_1: 'Lun 07/04 10:00', option_2: 'Mar 08/04 15:00', option_3: 'Mié 09/04 09:00' },
      });

      expect(result.isSuccess).toBe(true);
      expect(mockCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          contentSid: 'HXabc123',
          contentVariables: JSON.stringify({
            '1': 'María',
            '2': 'Lun 07/04 10:00',
            '3': 'Mar 08/04 15:00',
            '4': 'Mié 09/04 09:00',
          }),
        }),
      );
      // Não deve ter body (Content API substitui)
      expect(mockCreate.mock.calls[0][0].body).toBeUndefined();
    });

    it('mapeia variáveis para posicionais via contentVariables (ordem do body)', async () => {
      mockTemplateRepo.findBySlug.mockResolvedValueOnce({
        slug: 'test_tpl',
        body: 'Hello {{greeting}}, meet at {{place}} on {{date}}',
        contentSid: 'HXtest',
        isActive: true,
      });
      mockCreate.mockResolvedValueOnce({ sid: 'SM789', status: 'queued' });

      await service.sendWhatsApp({
        to: '+5491100001111',
        templateSlug: 'test_tpl',
        variables: { greeting: 'Hi', place: 'Office', date: '2026-04-07' },
      });

      const callArgs = mockCreate.mock.calls[0][0];
      const contentVars = JSON.parse(callArgs.contentVariables);
      expect(contentVars).toEqual({
        '1': 'Hi',
        '2': 'Office',
        '3': '2026-04-07',
      });
    });

    it('remetente alternativo (número do Sol, spec 078): `from` vira o remetente; omitido, segue o TWILIO_WHATSAPP_NUMBER', async () => {
      mockCreate.mockResolvedValue({ sid: 'SM-sol-1', status: 'queued' });
      await service.sendWithContentSid('+5491100001111', 'HXsol', { '1': 'https://x/y' }, '+5491199990000');
      expect(mockCreate).toHaveBeenLastCalledWith(expect.objectContaining({ from: 'whatsapp:+5491199990000' }));
      await service.sendWithContentSid('+5491100001111', 'HXsol', { '1': 'https://x/y' });
      expect(mockCreate).toHaveBeenLastCalledWith(expect.objectContaining({ from: 'whatsapp:+14155238886' }));
    });

    it('retorna fail se serviço não configurado', async () => {
      delete process.env.TWILIO_ACCOUNT_SID;
      const unconfigured = new TwilioMessagingService(mockTemplateRepo as any);

      const result = await unconfigured.sendWhatsApp({
        to: '+5491100001111',
        templateSlug: 'welcome',
      });

      expect(result.isFailure).toBe(true);
      expect(result.error).toContain('not configured');
    });

    it('retorna fail se número inválido', async () => {
      const result = await service.sendWhatsApp({
        to: '123',
        templateSlug: 'welcome',
      });

      expect(result.isFailure).toBe(true);
      expect(result.error).toContain('Invalid phone');
    });

    it('retorna fail se template não encontrado', async () => {
      mockTemplateRepo.findBySlug.mockResolvedValueOnce(null);

      const result = await service.sendWhatsApp({
        to: '+5491100001111',
        templateSlug: 'nonexistent',
      });

      expect(result.isFailure).toBe(true);
      expect(result.error).toContain('nonexistent');
    });

    it('retorna fail em erro do Twilio', async () => {
      mockTemplateRepo.findBySlug.mockResolvedValueOnce({
        slug: 'welcome',
        body: 'Hola {{name}}!',
        contentSid: null,
        isActive: true,
      });
      mockCreate.mockRejectedValueOnce(Object.assign(new Error('Rate limit exceeded'), { status: 429 }));

      const result = await service.sendWhatsApp({
        to: '+5491100001111',
        templateSlug: 'welcome',
        variables: { name: 'Juan' },
      });

      expect(result.isFailure).toBe(true);
      expect(result.error).toContain('Rate limit exceeded');
    });

    // CA-8 (spec 103, DF-6): só a recusa (4xx) é re-tentável; sem resposta ou 5xx = desfecho desconhecido.
    it.each([
      ['status 400 (recusa)', { status: 400 }, false],
      ['status 429 (recusa)', { status: 429 }, false],
      ['status 504 (gateway: pode ter processado)', { status: 504 }, true],
      ['sem status (timeout/conexão caída)', {}, true],
    ])('classifica a falha do Twilio: %s', async (_nome, extra, ambiguo) => {
      mockTemplateRepo.findBySlug.mockResolvedValue({ slug: 'welcome', body: 'Hola', contentSid: null, isActive: true });
      mockCreate.mockRejectedValueOnce(Object.assign(new Error('boom'), extra));

      const result = await service.sendWhatsApp({ to: '+5491100001111', templateSlug: 'welcome' });

      expect(result.isFailure).toBe(true);
      if (ambiguo) expect(result.error).toBe(PROVIDER_NO_RESPONSE_ERROR);
      else expect(result.error).toBe('Twilio error: boom');
    });

    it('inclui statusCallback quando TWILIO_STATUS_CALLBACK_URL configurado', async () => {
      process.env.TWILIO_STATUS_CALLBACK_URL = 'https://example.com/status';
      service = new TwilioMessagingService(mockTemplateRepo as any);

      mockTemplateRepo.findBySlug.mockResolvedValueOnce({
        slug: 'welcome',
        body: 'Hola!',
        contentSid: null,
        isActive: true,
      });
      mockCreate.mockResolvedValueOnce({ sid: 'SM111', status: 'queued' });

      await service.sendWhatsApp({
        to: '+5491100001111',
        templateSlug: 'welcome',
      });

      expect(mockCreate.mock.calls[0][0].statusCallback).toBe('https://example.com/status');

      delete process.env.TWILIO_STATUS_CALLBACK_URL;
    });

    it('envia Content API com statusCallback quando ambos configurados', async () => {
      process.env.TWILIO_STATUS_CALLBACK_URL = 'https://example.com/cb';
      service = new TwilioMessagingService(mockTemplateRepo as any);

      mockTemplateRepo.findBySlug.mockResolvedValueOnce({
        slug: 'test',
        body: 'Hi {{name}}',
        contentSid: 'HXcb',
        isActive: true,
      });
      mockCreate.mockResolvedValueOnce({ sid: 'SM-cb', status: 'queued' });

      await service.sendWhatsApp({
        to: '+5491100001111',
        templateSlug: 'test',
        variables: { name: 'Test' },
      });

      expect(mockCreate.mock.calls[0][0].statusCallback).toBe('https://example.com/cb');
      expect(mockCreate.mock.calls[0][0].contentSid).toBe('HXcb');

      delete process.env.TWILIO_STATUS_CALLBACK_URL;
    });

    it('envia free-form sem variáveis quando não fornecidas', async () => {
      mockTemplateRepo.findBySlug.mockResolvedValueOnce({
        slug: 'no_vars',
        body: 'Mensaje fijo sin variables',
        contentSid: null,
        isActive: true,
      });
      mockCreate.mockResolvedValueOnce({ sid: 'SM-nv', status: 'queued' });

      const result = await service.sendWhatsApp({
        to: '+5491100001111',
        templateSlug: 'no_vars',
      });

      expect(result.isSuccess).toBe(true);
      expect(mockCreate.mock.calls[0][0].body).toBe('Mensaje fijo sin variables');
    });
  });

  // ─── sendWithContentSid ───────────────────────────────────────

  describe('sendWithContentSid', () => {
    it('envia mensagem via Content API diretamente', async () => {
      mockCreate.mockResolvedValueOnce({ sid: 'SM-direct-1', status: 'queued' });

      const result = await service.sendWithContentSid(
        '+5491100001111',
        'HXdirect123',
        { '1': 'María', '2': 'Lun 07/04', '3': 'Mar 08/04' },
      );

      expect(result.isSuccess).toBe(true);
      expect(result.getValue().externalId).toBe('SM-direct-1');
      expect(mockCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          contentSid: 'HXdirect123',
          contentVariables: JSON.stringify({ '1': 'María', '2': 'Lun 07/04', '3': 'Mar 08/04' }),
          to: 'whatsapp:+5491100001111',
          from: 'whatsapp:+14155238886',
        }),
      );
    });

    it('retorna fail se serviço não configurado', async () => {
      delete process.env.TWILIO_ACCOUNT_SID;
      const unconfigured = new TwilioMessagingService(mockTemplateRepo as any);

      const result = await unconfigured.sendWithContentSid(
        '+5491100001111',
        'HXtest',
        { '1': 'value' },
      );

      expect(result.isFailure).toBe(true);
      expect(result.error).toContain('not configured');
    });

    it('retorna fail se número inválido', async () => {
      const result = await service.sendWithContentSid(
        '123',
        'HXtest',
        { '1': 'value' },
      );

      expect(result.isFailure).toBe(true);
      expect(result.error).toContain('Invalid phone');
    });

    it('retorna fail em erro do Twilio', async () => {
      mockCreate.mockRejectedValueOnce(new Error('Account suspended'));

      const result = await service.sendWithContentSid(
        '+5491100001111',
        'HXtest',
        { '1': 'value' },
      );

      expect(result.isFailure).toBe(true);
      expect(result.error).toContain('Account suspended');
    });

    it('inclui statusCallback quando variável de ambiente está definida', async () => {
      process.env.TWILIO_STATUS_CALLBACK_URL = 'https://example.com/status';
      service = new TwilioMessagingService(mockTemplateRepo as any);

      mockCreate.mockResolvedValueOnce({ sid: 'SM-cb', status: 'queued' });

      await service.sendWithContentSid(
        '+5491100001111',
        'HXtest',
        { '1': 'value' },
      );

      expect(mockCreate.mock.calls[0][0].statusCallback).toBe('https://example.com/status');
      delete process.env.TWILIO_STATUS_CALLBACK_URL;
    });
  });

  // ─── normalizeNumber (testado via sendWhatsApp) ────────────────

  describe('normalizeNumber (via sendWhatsApp)', () => {
    beforeEach(() => {
      mockTemplateRepo.findBySlug.mockResolvedValue({
        slug: 'tpl',
        body: 'Hi',
        contentSid: null,
        isActive: true,
      });
      mockCreate.mockResolvedValue({ sid: 'SM', status: 'queued' });
    });

    it('normaliza número argentino de 10 dígitos (adiciona +54)', async () => {
      await service.sendWhatsApp({ to: '1122334455', templateSlug: 'tpl' });
      expect(mockCreate.mock.calls[0][0].to).toBe('whatsapp:+541122334455');
    });

    it('normaliza número argentino de 13 dígitos com DDI 54 sem +', async () => {
      await service.sendWhatsApp({ to: '5491122334455', templateSlug: 'tpl' });
      expect(mockCreate.mock.calls[0][0].to).toBe('whatsapp:+5491122334455');
    });

    it('normaliza número brasileiro de 13 dígitos com DDI 55 sem +', async () => {
      await service.sendWhatsApp({ to: '5511987654321', templateSlug: 'tpl' });
      expect(mockCreate.mock.calls[0][0].to).toBe('whatsapp:+5511987654321');
    });

    it('adiciona + para números >= 11 dígitos sem DDI conhecido', async () => {
      await service.sendWhatsApp({ to: '44207946000', templateSlug: 'tpl' });
      expect(mockCreate.mock.calls[0][0].to).toBe('whatsapp:+44207946000');
    });

    it('aceita número já em formato E.164', async () => {
      await service.sendWhatsApp({ to: '+5491122334455', templateSlug: 'tpl' });
      expect(mockCreate.mock.calls[0][0].to).toBe('whatsapp:+5491122334455');
    });

    it('remove caracteres não numéricos', async () => {
      await service.sendWhatsApp({ to: '+54 (911) 2233-4455', templateSlug: 'tpl' });
      expect(mockCreate.mock.calls[0][0].to).toBe('whatsapp:+5491122334455');
    });

    it('retorna null para string vazia', async () => {
      const result = await service.sendWhatsApp({ to: '', templateSlug: 'tpl' });
      expect(result.isFailure).toBe(true);
    });
  });

  // ─── mapToContentVariables ────────────────────────────────────

  describe('mapToContentVariables', () => {
    it('mapeia variáveis na ordem de aparição no body', () => {
      const body = 'Hola {{name}}, tu cita es el {{date}} a las {{time}}';
      const vars = { name: 'Juan', date: '07/04', time: '10:00' };

      const result = service.mapToContentVariables(body, vars);

      expect(result).toEqual({ '1': 'Juan', '2': '07/04', '3': '10:00' });
    });

    it('ignora variáveis duplicadas no body', () => {
      const body = '{{name}} dijo {{name}}: tu cita es {{date}}';
      const vars = { name: 'Juan', date: '07/04' };

      const result = service.mapToContentVariables(body, vars);

      expect(result).toEqual({ '1': 'Juan', '2': '07/04' });
    });

    it('retorna string vazia para variável ausente', () => {
      const body = 'Hola {{name}}, {{missing_var}} aquí';
      const vars = { name: 'Juan' };

      const result = service.mapToContentVariables(body, vars);

      expect(result).toEqual({ '1': 'Juan', '2': '' });
    });

    it('retorna objeto vazio se body não tem placeholders', () => {
      const result = service.mapToContentVariables('Sin variables', {});

      expect(result).toEqual({});
    });

    it('usa o MESMO parser da elegibilidade por etapa (extractPlaceholders): ordem, sem duplicata, e tolera espaço nas chaves', () => {
      const { extractPlaceholders } = require('../../application/StageTemplateEligibility');
      const body = '{{name}} dijo {{name}}: {{ date }} — {{1}}';
      expect(extractPlaceholders(body)).toEqual(['name', 'date', '1']);
      // superconjunto do regex antigo (`\\w+` sem espaço): `{{ date }}` agora conta como posição 2
      expect(service.mapToContentVariables(body, { name: 'Juan', date: '07/04', '1': 'x' })).toEqual({ '1': 'Juan', '2': '07/04', '3': 'x' });
    });

    it('mapeia 4 variáveis do template qualified_worker na ordem correta', () => {
      const body = '{{slot_1}}{{slot_2}}{{slot_3}}{{case_number}}';
      const vars = {
        slot_1: 'Lun 07/04 10:00',
        slot_2: 'Mar 08/04 15:00',
        slot_3: 'Mié 09/04 09:00',
        case_number: '42',
        job_posting_id: 'jp-123', // extra var (not in body) should be ignored
      };

      const result = service.mapToContentVariables(body, vars);

      expect(result).toEqual({
        '1': 'Lun 07/04 10:00',
        '2': 'Mar 08/04 15:00',
        '3': 'Mié 09/04 09:00',
        '4': '42',
      });
    });
  });

  // ─── Espelho no Chatwoot (renderForChatwoot) ──────────────────
  // Regressão: a migration 063 deixou o body de complete_register_ofc como
  // '[Template aprovado Twilio — ...]' (placeholder), e esse placeholder era
  // espelhado pro Chatwoot como mensagem outgoing. O triage-service (Luz) lia
  // o placeholder como "o que ela disse" e respondia como se fosse o primeiro
  // contato. O espelho TEM que postar o texto real renderizado do template.
  describe('mirror no Chatwoot', () => {
    function buildWithChatwoot() {
      const mirrorOutgoingMessage = jest.fn().mockResolvedValue(undefined);
      const chatwoot = { mirrorOutgoingMessage } as any;
      const svc = new TwilioMessagingService(mockTemplateRepo as any, chatwoot);
      return { svc, mirrorOutgoingMessage };
    }

    it('espelha o texto REAL do template (não um placeholder) pro Chatwoot', async () => {
      const realBody =
        'Hola, soy Luz de EnLite. Tu registro como profesional quedó incompleto. ' +
        'Para activarlo, completá tu perfil en https://app.enlite.health.';
      mockTemplateRepo.findBySlug.mockResolvedValueOnce({
        slug: 'complete_register_ofc',
        body: realBody,
        contentSid: 'HXf7a25b327e14989f78e6d6d4572debc0',
        isActive: true,
      });
      mockCreate.mockResolvedValueOnce({ sid: 'SMmirror', status: 'queued' });

      const { svc, mirrorOutgoingMessage } = buildWithChatwoot();
      const result = await svc.sendWhatsApp({
        to: '+5491100001111',
        templateSlug: 'complete_register_ofc',
      });

      expect(result.isSuccess).toBe(true);

      // Envio inalterado: Content API com contentVariables vazio (template sem variáveis).
      expect(mockCreate.mock.calls[0][0].contentSid).toBe(
        'HXf7a25b327e14989f78e6d6d4572debc0',
      );
      expect(mockCreate.mock.calls[0][0].contentVariables).toBe('{}');

      // Espelho recebe o texto real, com o SID do Twilio como source_id.
      expect(mirrorOutgoingMessage).toHaveBeenCalledTimes(1);
      const mirrored = mirrorOutgoingMessage.mock.calls[0][0];
      expect(mirrored.content).toBe(realBody);
      expect(mirrored.content).not.toMatch(/Template aprovado|Content API/);
      expect(mirrored.twilioSid).toBe('SMmirror');
      expect(mirrored.phone).toBe('+5491100001111');
    });

    it('interpola variáveis nomeadas no texto espelhado', async () => {
      mockTemplateRepo.findBySlug.mockResolvedValueOnce({
        slug: 'ar_vacancy_match_complete',
        body: '¡Hola {{worker_name}}! Hay una oportunidad en {{patient_zone}}.',
        contentSid: 'HXmatch',
        isActive: true,
      });
      mockCreate.mockResolvedValueOnce({ sid: 'SMmatch', status: 'queued' });

      const { svc, mirrorOutgoingMessage } = buildWithChatwoot();
      await svc.sendWhatsApp({
        to: '+5491100001111',
        templateSlug: 'ar_vacancy_match_complete',
        variables: { worker_name: 'Sabrina', patient_zone: 'Palermo' },
      });

      expect(mirrorOutgoingMessage.mock.calls[0][0].content).toBe(
        '¡Hola Sabrina! Hay una oportunidad en Palermo.',
      );
    });

    // PII guard (achado do gate, 2ª rodada): falha do mirror não pode logar o
    // telefone cru nem a message crua do erro do Chatwoot (podia carregar o
    // telefone de volta, vindo da URL/corpo da request).
    it('PII: falha do mirror → telefone mascarado, err.message nunca cru no console.warn', async () => {
      const warnSpy = jest.spyOn(console, 'warn').mockImplementation();
      mockTemplateRepo.findBySlug.mockResolvedValueOnce({
        slug: 'complete_register_ofc',
        body: 'texto',
        contentSid: 'HXf7a25b327e14989f78e6d6d4572debc0',
        isActive: true,
      });
      mockCreate.mockResolvedValueOnce({ sid: 'SMmirror-fail', status: 'queued' });
      const SENSITIVE_PHONE = '+5491122334455';
      const sensitiveMessage = `Chatwoot rejected contact for ${SENSITIVE_PHONE}`;
      const mirrorOutgoingMessage = jest.fn().mockRejectedValue(Object.assign(new Error(sensitiveMessage), { code: 'ECONNRESET' }));
      const svc = new TwilioMessagingService(mockTemplateRepo as any, { mirrorOutgoingMessage } as any);

      await svc.sendWhatsApp({ to: SENSITIVE_PHONE, templateSlug: 'complete_register_ofc' });

      expect(warnSpy).toHaveBeenCalledTimes(1);
      const args = warnSpy.mock.calls[0];
      const joined = JSON.stringify(args);
      expect(joined).not.toContain(SENSITIVE_PHONE.replace('+', ''));
      expect(joined).not.toContain(sensitiveMessage);
      expect(args[0]).toContain('+549******4455');
      expect(args[1]).toEqual(expect.objectContaining({ errorName: 'Error', code: 'ECONNRESET' }));
      warnSpy.mockRestore();
    });

    // Sabotagem: reproduz o console.warn ANTIGO (telefone + message crus) —
    // prova que a asserção acima detectaria o vazamento se o fix fosse desfeito.
    it('sabotagem: reproduzindo o console.warn ANTIGO (telefone+message crus) do mirror, a asserção acima cairia', () => {
      const warnSpy = jest.spyOn(console, 'warn').mockImplementation();
      const SENSITIVE_PHONE = '+5491122334455';
      console.warn(`[Chatwoot mirror] failed to mirror sid=SM1 phone=${SENSITIVE_PHONE}: boom`);
      const oldArgs = warnSpy.mock.calls[0];
      expect(String(oldArgs[0])).toContain(SENSITIVE_PHONE); // confirma: o formato antigo vazava
      warnSpy.mockRestore();
    });
  });

  // ─── PII: nenhum valor de variável nem telefone em log/erro ─────
  describe('PII — log do envio e erro de telefone inválido', () => {
    const NAME_SENTINEL = 'ZZSENTINELA Prestador';
    const INVALID_PHONE_SENTINEL = '987654321'; // 9 dígitos → normalizeNumber devolve null

    it('log do envio não carrega valor de variável nem telefone (nome sentinela)', async () => {
      const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map(m =>
        jest.spyOn(console, m).mockImplementation(),
      );
      mockTemplateRepo.findBySlug.mockResolvedValue({
        slug: 'talentum_incomplete_reminder',
        body: 'Hola {{worker_name}}',
        contentSid: 'HXabc',
      });
      mockCreate.mockResolvedValue({ sid: 'SMok', status: 'queued' });

      const result = await service.sendWhatsApp({
        to: '+5491155550000',
        templateSlug: 'talentum_incomplete_reminder',
        variables: { worker_name: NAME_SENTINEL },
      });

      expect(result.isSuccess).toBe(true);
      const logged = JSON.stringify(spies.flatMap(s => s.mock.calls));
      expect(logged).toContain('talentum_incomplete_reminder'); // o log ainda existe e traz o slug
      expect(logged).not.toContain('ZZSENTINELA');
      expect(logged).not.toContain('5491155550000');
      spies.forEach(s => s.mockRestore());
    });

    it('telefone inválido (sendWhatsApp) → error não contém o telefone e segue classificado INVALID_PHONE', async () => {
      const result = await service.sendWhatsApp({
        to: INVALID_PHONE_SENTINEL,
        templateSlug: 'x',
        variables: { worker_name: NAME_SENTINEL },
      });

      expect(result.isFailure).toBe(true);
      expect(result.error).not.toContain(INVALID_PHONE_SENTINEL);
      expect(classifyMessagingFailureReason(result.error)).toBe('INVALID_PHONE');
    });

    it('telefone inválido (sendWithContentSid) → error não contém o telefone e segue classificado INVALID_PHONE', async () => {
      const result = await service.sendWithContentSid(INVALID_PHONE_SENTINEL, 'HXabc', { '1': 'a' });

      expect(result.isFailure).toBe(true);
      expect(result.error).not.toContain(INVALID_PHONE_SENTINEL);
      expect(classifyMessagingFailureReason(result.error)).toBe('INVALID_PHONE');
    });

    it('erro do SDK que ecoa o telefone → redigido, e a classificação não muda (PROVIDER_ERROR)', async () => {
      const raw = "The 'To' number +5491112345678 is not a valid phone number. (21211)";
      mockTemplateRepo.findBySlug.mockResolvedValue({ slug: 's', body: 'Hola', contentSid: 'HXabc' });
      mockCreate.mockRejectedValue(Object.assign(new Error(raw), { status: 400 }));

      const result = await service.sendWhatsApp({ to: '+5491155550000', templateSlug: 's' });
      const viaContentSid = await service.sendWithContentSid('+5491155550000', 'HXabc', { '1': 'a' });

      for (const r of [result, viaContentSid]) {
        expect(r.isFailure).toBe(true);
        expect(r.error).not.toContain('5491112345678');
        expect(r.error).toContain('21211');
        expect(classifyMessagingFailureReason(r.error)).toBe(classifyMessagingFailureReason(`Twilio error: ${raw}`));
        expect(classifyMessagingFailureReason(r.error)).toBe('PROVIDER_ERROR');
      }
    });
  });

  // ─── Guard de tokens PII não-resolvidos ───────────────────────
  // Regressão de 2026-05-21: 167 workers receberam "Hola tk_<hash>" em vez do
  // nome porque o caller esqueceu de chamar TokenService.resolveVariables.
  describe('guardUnresolvedTokens', () => {
    it('sendWhatsApp REJEITA envio quando variables contém tk_ não resolvido', async () => {
      mockTemplateRepo.findBySlug.mockResolvedValue({
        slug: 'talentum_incomplete_reminder',
        body: 'Hola {{worker_name}}',
        contentSid: 'HXabc',
      });

      const result = await service.sendWhatsApp({
        to: '+5491176614743',
        templateSlug: 'talentum_incomplete_reminder',
        variables: { worker_name: 'tk_1becdd3bd1fea388' },
      });

      expect(result.isFailure).toBe(true);
      expect(result.error).toMatch(/Unresolved PII tokens/);
      expect(result.error).toContain('worker_name=tk_1becdd3bd1fea388');
      expect(mockCreate).not.toHaveBeenCalled();
    });

    it('sendWhatsApp ACEITA envio quando variables tem só valores plaintext', async () => {
      mockTemplateRepo.findBySlug.mockResolvedValue({
        slug: 'talentum_incomplete_reminder',
        body: 'Hola {{worker_name}}',
        contentSid: 'HXabc',
      });
      mockCreate.mockResolvedValue({ sid: 'SMok', status: 'queued' });

      const result = await service.sendWhatsApp({
        to: '+5491176614743',
        templateSlug: 'talentum_incomplete_reminder',
        variables: { worker_name: 'João Silva' },
      });

      expect(result.isSuccess).toBe(true);
      expect(mockCreate).toHaveBeenCalledTimes(1);
    });

    it('sendWithContentSid REJEITA envio quando contentVariables contém tk_', async () => {
      const result = await service.sendWithContentSid(
        '+5491176614743',
        'HXabc',
        { '1': 'tk_abc123def456' },
      );

      expect(result.isFailure).toBe(true);
      expect(result.error).toMatch(/Unresolved PII tokens/);
      expect(mockCreate).not.toHaveBeenCalled();
    });

    it('não bloqueia valores que apenas começam com letras parecidas (ex: "tkachenko")', async () => {
      mockTemplateRepo.findBySlug.mockResolvedValue({
        slug: 'talentum_incomplete_reminder',
        body: 'Hola {{worker_name}}',
        contentSid: 'HXabc',
      });
      mockCreate.mockResolvedValue({ sid: 'SMok', status: 'queued' });

      const result = await service.sendWhatsApp({
        to: '+5491176614743',
        templateSlug: 'talentum_incomplete_reminder',
        variables: { worker_name: 'Tkachenko' },
      });

      expect(result.isSuccess).toBe(true);
      expect(mockCreate).toHaveBeenCalledTimes(1);
    });
  });

  describe('o template ENVIADO é o do slug pedido — nunca outro (DEC-12)', () => {
    /** Dois templates aprovados, com Content SID e corpo DIFERENTES. */
    const A = { slug: 'tpl_a', body: 'Hola {{worker_name}}', contentSid: 'HXaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', isActive: true };
    const B = { slug: 'tpl_b', body: 'Caso {{case_number}} — {{worker_name}}', contentSid: 'HXbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', isActive: true };

    beforeEach(() => {
      mockTemplateRepo.findBySlug.mockImplementation(async (slug: string) => (slug === A.slug ? A : slug === B.slug ? B : null));
      mockCreate.mockResolvedValue({ sid: 'SM123', status: 'queued' });
    });

    it('slug B → contentSid de B e variáveis na ordem do corpo de B', async () => {
      const res = await service.sendWhatsApp({ to: '+5491100001111', templateSlug: 'tpl_b', variables: { worker_name: 'María', case_number: '1042' } });

      expect(res.isSuccess).toBe(true);
      expect(mockTemplateRepo.findBySlug).toHaveBeenCalledWith('tpl_b');
      const arg = mockCreate.mock.calls[0][0];
      expect(arg.contentSid).toBe(B.contentSid);
      expect(arg.contentSid).not.toBe(A.contentSid);
      // A ordem é a do corpo de B: {{case_number}} é o slot 1, {{worker_name}} o 2.
      expect(JSON.parse(arg.contentVariables)).toEqual({ '1': '1042', '2': 'María' });
    });

    it('trocar o slug entre dois envios troca o Content SID — não fica preso no primeiro', async () => {
      await service.sendWhatsApp({ to: '+5491100001111', templateSlug: 'tpl_a', variables: { worker_name: 'María' } });
      await service.sendWhatsApp({ to: '+5491100001111', templateSlug: 'tpl_b', variables: { worker_name: 'María', case_number: '1042' } });

      expect(mockCreate.mock.calls.map((c) => c[0].contentSid)).toEqual([A.contentSid, B.contentSid]);
      // E cada envio usou o mapeamento do SEU corpo (A tem 1 slot; B tem 2).
      expect(JSON.parse(mockCreate.mock.calls[0][0].contentVariables)).toEqual({ '1': 'María' });
      expect(JSON.parse(mockCreate.mock.calls[1][0].contentVariables)).toEqual({ '1': '1042', '2': 'María' });
    });

    it('slug que não existe não cai em template nenhum: falha, e nada é enviado', async () => {
      const res = await service.sendWhatsApp({ to: '+5491100001111', templateSlug: 'tpl_inexistente', variables: {} });
      expect(res.isFailure).toBe(true);
      expect(mockCreate).not.toHaveBeenCalled();
    });
  });
});
