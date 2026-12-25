import type { Request, Response, NextFunction } from 'express';
import type { MultiAuthService } from '../../infrastructure/MultiAuthService';

/**
 * Só a chave de serviço (`ENLITE_API_KEYS`) no `Authorization: Bearer`, que é como o triage-service (a Luz) já chama.
 * Diferente do `requireApiKey()` (lê `x-api-key`) e do `requireStaffOrApiKey()` (aceita também staff Firebase):
 * aqui token de pessoa nunca passa. O contexto de banco é do `systemContextMiddleware` da rota.
 */
export function requireBearerApiKey(auth: Pick<MultiAuthService, 'tryAuthenticateAsApiKey'>) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const header = req.headers.authorization;
    const ctx = header?.startsWith('Bearer ') ? auth.tryAuthenticateAsApiKey(header.slice(7)) : null;
    if (!ctx) {
      res.status(401).end();
      return;
    }
    req.authContext = ctx;
    next();
  };
}
