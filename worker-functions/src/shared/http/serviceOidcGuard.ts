/**
 * Fábrica da guarda serviço a serviço, FAIL-CLOSED: só Bearer OIDC, audience = `CLOUD_RUN_SERVICE_URL` (verificada pelo Google),
 * `email_verified === true` e e-mail na allowlist lida da env `envName` (vírgula). Allowlist vazia/ausente ou qualquer falha → 403.
 *
 * `requireWorkerDeviceService` e `requirePersonTreeService` (módulo identity) têm a MESMA forma e ainda não usam esta fábrica:
 * migrá-las é dívida registrada (outro dono; fora do escopo da spec 114).
 */
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { OAuth2Client } from 'google-auth-library';
import { logger } from '@shared/logging';

export interface ServiceOidcGuardOptions {
  /** Nome da env com a lista de SAs permitidas, separadas por vírgula. */
  envName: string;
  /** Rótulo do log, ex. `prescreening-eligibility`. */
  label: string;
}

export function createServiceOidcGuard({ envName, label }: ServiceOidcGuardOptions): RequestHandler {
  const client = new OAuth2Client();
  return async (req: Request, res: Response, next: NextFunction) => {
    const header = req.headers.authorization;
    const allowed = (process.env[envName] ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (header?.startsWith('Bearer ') && header.length > 7 && allowed.length > 0) {
      try {
        const ticket = await client.verifyIdToken({ idToken: header.slice(7), audience: process.env.CLOUD_RUN_SERVICE_URL });
        const payload = ticket.getPayload();
        if (payload?.email_verified === true && payload.email && allowed.includes(payload.email)) return next();
      } catch (err) {
        // só o nome do erro: a mensagem do verificador pode ecoar o token
        logger.warn({ error: err instanceof Error ? err.name : 'error' }, `[${label}] verificação OIDC falhou`);
      }
    }
    res.status(403).json({ error: 'Forbidden' });
  };
}
