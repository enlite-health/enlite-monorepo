/**
 * Spec 106, DF-11 / CA-19 — dublê do Twilio e isolamento. Sem canal real: o "stub" é um servidor http local efêmero.
 */
import http from 'http';
import { AddressInfo } from 'net';
import { TwilioStubMessagingService, TWILIO_TEST_DOUBLE_UNREACHABLE } from '../TwilioStubMessagingService';
import { TwilioMessagingService } from '../../TwilioMessagingService';
import { buildTwilioLeg } from '../../../../../bootstrap/buildMessagingService';
import { PROVIDER_NO_RESPONSE_ERROR } from '../../../domain/outboxOutcome';

jest.mock('@shared/database/DatabaseConnection', () => ({ DatabaseConnection: { getInstance: jest.fn() } }));

function startServer(status: number): Promise<{ url: string; bodies: string[]; close: () => Promise<void> }> {
  const bodies: string[] = [];
  const server = http.createServer((req, res) => {
    let b = '';
    req.on('data', (c) => { b += c; });
    req.on('end', () => {
      bodies.push(b);
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ sid: 'SMX', status: 'queued' }));
    });
  });
  return new Promise((resolve) =>
    server.listen(0, '127.0.0.1', () =>
      resolve({
        url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/twilio-stub`,
        bodies,
        close: () => new Promise<void>((r) => server.close(() => r())),
      })));
}

const OPTS = { to: '+5491100000001', templateSlug: 'ar_vacancy_match_complete', variables: { worker_name: 'x' } };

describe('TwilioStubMessagingService', () => {
  it('stub aceita (2xx) → ok, com o telefone de destino', async () => {
    const s = await startServer(200);
    const svc = new TwilioStubMessagingService({} as never, null, s.url);
    const r = await svc.sendWhatsApp(OPTS);
    expect(r.isFailure).toBe(false);
    expect(r.getValue()).toMatchObject({ externalId: 'SMX', to: '+5491100000001' });
    expect(JSON.parse(s.bodies[0])).toMatchObject({ to: '+5491100000001', templateSlug: 'ar_vacancy_match_complete' });
    await s.close();
  });

  it('stub recusa (4xx) → falha `Twilio error:` (recusa, não ambígua)', async () => {
    const s = await startServer(400);
    const r = await new TwilioStubMessagingService({} as never, null, s.url).sendWhatsApp(OPTS);
    expect(r.isFailure).toBe(true);
    expect(r.error).toBe('Twilio error: 400');
    await s.close();
  });

  it('CA-19: stub DESLIGADO → TWILIO_TEST_DOUBLE_UNREACHABLE — nunca o desfecho ambíguo PROVIDER_NO_RESPONSE_ERROR', async () => {
    const s = await startServer(200);
    const url = s.url;
    await s.close(); // porta fechada: conexão recusada
    const r = await new TwilioStubMessagingService({} as never, null, url).sendWhatsApp(OPTS);
    expect(r.isFailure).toBe(true);
    expect(r.error).toBe(TWILIO_TEST_DOUBLE_UNREACHABLE);
    expect(r.error).not.toBe(PROVIDER_NO_RESPONSE_ERROR);
  });
});

describe('buildTwilioLeg (fábrica) — o dublê só existe em NODE_ENV=test', () => {
  const OLD = { ...process.env };
  afterEach(() => { process.env = { ...OLD }; });

  it('NODE_ENV=test + env → dublê', () => {
    process.env.NODE_ENV = 'test';
    process.env.TWILIO_MESSAGING_DOUBLE_URL = 'http://127.0.0.1:1/x';
    expect(buildTwilioLeg({} as never, null)).toBeInstanceOf(TwilioStubMessagingService);
  });

  it('NODE_ENV=production + env setada → serviço REAL (a env é ignorada)', () => {
    process.env.NODE_ENV = 'production';
    process.env.TWILIO_MESSAGING_DOUBLE_URL = 'http://127.0.0.1:1/x';
    const leg = buildTwilioLeg({} as never, null);
    expect(leg).toBeInstanceOf(TwilioMessagingService);
    expect(leg).not.toBeInstanceOf(TwilioStubMessagingService);
  });

  it('NODE_ENV=test sem a env → serviço real', () => {
    process.env.NODE_ENV = 'test';
    delete process.env.TWILIO_MESSAGING_DOUBLE_URL;
    expect(buildTwilioLeg({} as never, null)).not.toBeInstanceOf(TwilioStubMessagingService);
  });
});
