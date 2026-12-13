import { createHash, timingSafeEqual } from 'crypto';
import type { Request, Response } from 'express';
import { logger } from '@shared/logging';

export interface WebhookChannel {
  calendar_id: string;
  token_sha256: string;
}

/**
 * Webhook do Google Calendar (spec 119 §9.6, CA-13). Rota pública: a única prova de origem é o token do canal (só o Google
 * o recebeu), comparado por hash com `timingSafeEqual`. SEMPRE 200 (erro faz o Google reenviar; o job de hora em hora recupera
 * o que se perder). Canal desconhecido ou token errado: 200 sem agir + contagem `enquadre.calendar_webhook_rejected`.
 * Não loga headers nem corpo (só o motivo, que é um enum).
 */
export class GoogleCalendarWebhookController {
  constructor(
    private readonly findChannel: (channelId: string) => Promise<WebhookChannel | null>,
    private readonly importer: { execute(calendarId: string): Promise<unknown> },
  ) {}

  async handle(req: Request, res: Response): Promise<void> {
    const header = (name: string) => {
      const v = req.headers[name];
      return typeof v === 'string' ? v : '';
    };
    const channelId = header('x-goog-channel-id');
    const token = header('x-goog-channel-token');
    const state = header('x-goog-resource-state');
    try {
      const channel = channelId && token ? await this.findChannel(channelId) : null;
      if (!channel) return this.reject(res, channelId && token ? 'unknown_channel' : 'missing_headers');
      if (!tokenMatches(token, channel.token_sha256)) return this.reject(res, 'bad_token');
      if (state === 'exists') await this.importer.execute(channel.calendar_id); // `sync` (handshake) não faz nada
    } catch (err) {
      logger.error({ errorName: err instanceof Error ? err.name : 'unknown' }, 'enquadre.calendar_webhook_failed');
    }
    res.status(200).end();
  }

  private reject(res: Response, reason: string): void {
    logger.warn({ reason }, 'enquadre.calendar_webhook_rejected');
    res.status(200).end();
  }
}

function tokenMatches(token: string, storedHashHex: string): boolean {
  const got = createHash('sha256').update(token).digest();
  const want = Buffer.from(storedHashHex, 'hex');
  return want.length === got.length && timingSafeEqual(got, want);
}
