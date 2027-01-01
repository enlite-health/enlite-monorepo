import rateLimit from 'express-rate-limit';
import { clientIpKey } from '@shared/http/clientIp';

/** Limite por minuto e por IP de quem chama. Sem a chave explícita, todo mundo cai no IP interno do Cloud Run, num balde só. */
export const ipRateLimitPerMinute = (max: number, message: unknown = { success: false, error: 'Too many requests' }) =>
  rateLimit({
    windowMs: 60 * 1000,
    max,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: clientIpKey,
    message,
  });
