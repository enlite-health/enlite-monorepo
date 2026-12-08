import { randomBytes } from 'crypto';

/** Referência curta e opaca do evento de conflito (sem PII): o time acha o caso pelo log `claim_conflict` e une as fichas. */
export function newConflictRef(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  return Array.from(randomBytes(4), (b) => alphabet[b % alphabet.length]).join('');
}

/**
 * Link de "Quiero unir mis datos" para o número da Luz. O número vem SEMPRE da env (`TWILIO_WHATSAPP_NUMBER`, um dono só, D514):
 * nunca literal no código. Sem a env não há link (o chamador responde o 409 sem `handoffUrl`).
 */
export function buildHandoffUrl(ref: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  return luzUrl(`Quiero unir mis datos (ref. ${ref})`, env);
}

/** Link de "No es mi celular" (tela "Confirmá tu celular" do login do app): mesma Luz, mesmo número da env, texto sem PII (só a ref opaca). */
export function buildNotMyPhoneUrl(ref: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  return luzUrl(`No es mi celular (ref. ${ref})`, env);
}

function luzUrl(text: string, env: NodeJS.ProcessEnv): string | undefined {
  const digits = (env.TWILIO_WHATSAPP_NUMBER ?? '').replace(/\D/g, '');
  if (!digits) return undefined;
  return `https://wa.me/${digits}?text=${encodeURIComponent(text)}`;
}
