import sgMail from '@sendgrid/mail';
import { SendGridReguaEmailSender, SinkReguaEmailSender, buildReguaEmailSender } from '../ReguaEmailSender';

jest.mock('@sendgrid/mail', () => ({ __esModule: true, default: { setApiKey: jest.fn(), send: jest.fn() } }));
const send = sgMail.send as unknown as jest.Mock;

const MSG = { to: 'destino@regua.invalid', subject: 'assunto QA', html: '<p>oi</p>' };
const env = { ...process.env };
afterEach(() => { process.env = { ...env }; send.mockReset(); });

describe('ReguaEmailSender', () => {
  it('sink devolve test-sink-<uuid> sem chamar o SendGrid', async () => {
    const r = await new SinkReguaEmailSender().send(MSG);
    expect(r.messageId).toMatch(/^test-sink-[0-9a-f-]{36}$/);
    expect(send).not.toHaveBeenCalled();
  });

  it('SendGrid em NODE_ENV=test lança e não chama a rede (assertCanSend)', async () => {
    process.env.NODE_ENV = 'test';
    await expect(new SendGridReguaEmailSender('SG.chave-falsa').send(MSG)).rejects.toThrow(/ambiente de teste/);
    expect(send).not.toHaveBeenCalled();
  });

  it('SendGrid sem chave lança e não chama a rede', async () => {
    process.env.NODE_ENV = 'production';
    await expect(new SendGridReguaEmailSender('').send(MSG)).rejects.toThrow(/sem SENDGRID_API_KEY/);
    expect(send).not.toHaveBeenCalled();
  });

  it('SendGrid devolve o x-message-id da resposta', async () => {
    process.env.NODE_ENV = 'production';
    send.mockResolvedValue([{ statusCode: 202, headers: { 'x-message-id': 'abc123' } }, {}]);
    const r = await new SendGridReguaEmailSender('SG.chave-falsa').send(MSG);
    expect(r).toEqual({ messageId: 'abc123' });
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ to: MSG.to, subject: MSG.subject, html: MSG.html }));
  });

  it('SendGrid sem x-message-id na resposta lança (não finge entrega)', async () => {
    process.env.NODE_ENV = 'production';
    send.mockResolvedValue([{ statusCode: 202, headers: {} }, {}]);
    await expect(new SendGridReguaEmailSender('SG.chave-falsa').send(MSG)).rejects.toThrow(/x-message-id/);
  });

  it('a mensagem de erro do adapter nunca contém o destinatário', async () => {
    process.env.NODE_ENV = 'production';
    send.mockRejectedValue(Object.assign(new Error(`falha para ${MSG.to}`), { code: 401 }));
    const err = await new SendGridReguaEmailSender('SG.chave-falsa').send(MSG).catch((e: Error) => e);
    expect(String((err as Error).message)).not.toContain(MSG.to);
    expect((err as { code?: number }).code).toBe(401);
  });

  it('buildReguaEmailSender: sink em NODE_ENV=test, SendGrid fora dele', () => {
    process.env.NODE_ENV = 'test';
    expect(buildReguaEmailSender()).toBeInstanceOf(SinkReguaEmailSender);
    process.env.NODE_ENV = 'production';
    expect(buildReguaEmailSender()).toBeInstanceOf(SendGridReguaEmailSender);
  });
});
