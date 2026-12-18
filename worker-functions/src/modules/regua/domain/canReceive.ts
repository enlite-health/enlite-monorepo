// Guarda única de quem pode receber a régua (DF-3/DF-18). Pura: os fatos vêm lidos pelo chamador.
export const REGUA_COUNTRY = 'AR';
export const DECLINE_COOLDOWN_DAYS = 30; // SUP-4

export type ContactBasisDenial = 'COUNTRY_BLOCKED' | 'COUNTRY_MISMATCH' | 'SIN_VINCULO';
export type CanReceiveDenial = ContactBasisDenial | 'OPT_OUT' | 'DECLINED_RECENTLY' | 'IS_TEST';

/**
 * lex C2: 'AR' no banco é DEFAULT — o país vale por dois sinais (coluna + telefone +54).
 * lex C1: só quem ela mesma entregou o dado e aceitou o aviso (não ficha importada).
 * Regra extraída de InvitePresentationMeetingUseCase (ordem preservada).
 */
export function contactBasisDenial(w: { country: string | null; phoneAr: boolean; hasLink: boolean }): ContactBasisDenial | null {
  if (w.country !== REGUA_COUNTRY) return 'COUNTRY_BLOCKED';
  if (!w.phoneAr) return 'COUNTRY_MISMATCH';
  if (!w.hasLink) return 'SIN_VINCULO';
  return null;
}

export type CanReceiveInput = {
  optedOut: boolean;
  country: string | null;
  phoneAr: boolean;
  hasLink: boolean;
  lastDeclinedAt: Date | null;
  isTest: boolean;
  isProduction: boolean;
  now: Date;
};

export function canReceive(i: CanReceiveInput): { ok: true } | { ok: false; reason: CanReceiveDenial } {
  if (i.optedOut) return { ok: false, reason: 'OPT_OUT' };
  if (i.isTest && i.isProduction) return { ok: false, reason: 'IS_TEST' };
  const basis = contactBasisDenial(i);
  if (basis) return { ok: false, reason: basis };
  if (i.lastDeclinedAt && i.now.getTime() - i.lastDeclinedAt.getTime() < DECLINE_COOLDOWN_DAYS * 86_400_000) {
    return { ok: false, reason: 'DECLINED_RECENTLY' };
  }
  return { ok: true };
}
