import { createHmac, randomUUID, timingSafeEqual } from 'crypto';
import {
  ACTION_TOKEN_TTL_SECONDS, decodeActionBody, encodeActionBody, isActionTokenExpired, type LinkAction,
} from '../domain/actionToken';
import type { ActionTokenCheck, ActionTokens } from '../application/actionPorts';

/** Token `<corpo>.<hmac-sha256>` com o segredo REGUA_LINK_HMAC_SECRET (DF-21); comparação em tempo constante. */
export class HmacActionTokens implements ActionTokens {
  constructor(private readonly secret: string) {
    if (!secret) throw new Error('REGUA_LINK_HMAC_SECRET vazio: o link do e-mail não pode ser assinado');
  }

  private mac(body: string): Buffer {
    return createHmac('sha256', this.secret).update(body).digest();
  }

  issue(stepId: string, action: LinkAction, now: Date): string {
    const body = encodeActionBody({
      stepId, action, nonce: randomUUID(), exp: Math.floor(now.getTime() / 1000) + ACTION_TOKEN_TTL_SECONDS,
    });
    return `${body}.${this.mac(body).toString('base64url')}`;
  }

  verify(token: string, now: Date): ActionTokenCheck {
    const parts = token.split('.');
    if (parts.length !== 2 || !parts[0] || !parts[1]) return { ok: false, reason: 'MALFORMED' };
    const given = Buffer.from(parts[1], 'base64url');
    const want = this.mac(parts[0]);
    if (given.length !== want.length || !timingSafeEqual(given, want)) return { ok: false, reason: 'BAD_SIGNATURE' };
    const payload = decodeActionBody(parts[0]);
    if (!payload) return { ok: false, reason: 'MALFORMED' };
    return isActionTokenExpired(payload, now) ? { ok: false, reason: 'EXPIRED' } : { ok: true, payload };
  }
}
