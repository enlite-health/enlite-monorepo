/** Spec 119 T157 (CA-13): webhook do Google Calendar. Sem rede, sem banco; tokens sintéticos. */
import { createHash } from 'crypto';
import type { Request, Response } from 'express';
import { GoogleCalendarWebhookController } from '../GoogleCalendarWebhookController';
import { logger } from '@shared/logging';

const TOKEN = 'token-sintetico';
const channel = { calendar_id: 'cal-1', token_sha256: createHash('sha256').update(TOKEN).digest('hex') };

function run(headers: Record<string, string>, found: typeof channel | null = channel) {
  const importer = { execute: jest.fn().mockResolvedValue({}) };
  const findChannel = jest.fn().mockResolvedValue(found);
  const status = jest.fn().mockReturnThis();
  const res = { status, end: jest.fn() } as unknown as Response;
  const done = new GoogleCalendarWebhookController(findChannel, importer).handle({ headers } as unknown as Request, res);
  return { importer, findChannel, status, done };
}
const h = (token: string, state = 'exists') => ({ 'x-goog-channel-id': 'ch-1', 'x-goog-channel-token': token, 'x-goog-resource-state': state });

describe('GoogleCalendarWebhookController (CA-13)', () => {
  let warn: jest.SpyInstance;
  beforeEach(() => { warn = jest.spyOn(logger, 'warn').mockImplementation(() => undefined as never); });
  afterEach(() => jest.restoreAllMocks());

  it('token certo + exists: sincroniza a agenda do canal e responde 200', async () => {
    const r = run(h(TOKEN));
    await r.done;
    expect(r.importer.execute).toHaveBeenCalledWith('cal-1');
    expect(r.status).toHaveBeenCalledWith(200);
    expect(warn).not.toHaveBeenCalled();
  });

  it('token errado: 200, não sincroniza, conta a recusa', async () => {
    const r = run(h('outro-token'));
    await r.done;
    expect(r.importer.execute).not.toHaveBeenCalled();
    expect(r.status).toHaveBeenCalledWith(200);
    expect(warn).toHaveBeenCalledWith({ reason: 'bad_token' }, 'enquadre.calendar_webhook_rejected');
  });

  it('canal desconhecido: 200, não sincroniza, conta a recusa', async () => {
    const r = run(h(TOKEN), null);
    await r.done;
    expect(r.importer.execute).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith({ reason: 'unknown_channel' }, 'enquadre.calendar_webhook_rejected');
  });

  it('sem headers: 200 sem nem consultar o banco', async () => {
    const r = run({});
    await r.done;
    expect(r.findChannel).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith({ reason: 'missing_headers' }, 'enquadre.calendar_webhook_rejected');
  });

  it('state sync (handshake): 200 sem sincronizar', async () => {
    const r = run(h(TOKEN, 'sync'));
    await r.done;
    expect(r.importer.execute).not.toHaveBeenCalled();
    expect(r.status).toHaveBeenCalledWith(200);
  });

  it('falha na importação: ainda 200 (erro faria o Google reenviar)', async () => {
    const r = run(h(TOKEN));
    r.importer.execute.mockRejectedValueOnce(new Error('boom'));
    jest.spyOn(logger, 'error').mockImplementation(() => undefined as never);
    await r.done;
    expect(r.status).toHaveBeenCalledWith(200);
  });
});
