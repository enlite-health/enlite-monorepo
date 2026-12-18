import { ApiError } from '@infrastructure/http/ApiError';

/** O `code` ESTÁVEL do backend (e o status HTTP) decide a chave de i18n; a frase de `error` é para humano e pode mudar. */
export function presenceReviewErrorKey(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.status === 409 || err.code === 'EXCEPTION_ALREADY_DECIDED') return 'admin.presenceReview.errors.alreadyDecided';
    if (err.status === 404 || err.code === 'EXCEPTION_NOT_FOUND') return 'admin.presenceReview.errors.notFound';
    if (err.status === 503 || err.code === 'UPSTREAM_UNAVAILABLE') return 'admin.presenceReview.errors.unavailable';
  }
  return 'admin.presenceReview.errors.generic';
}

/** 403 da rota = a conta não tem a célula (mesmo com o engine do front desligado): a página mostra "Sin acceso". */
export const isForbidden = (err: unknown): boolean => err instanceof ApiError && err.status === 403;

/** Códigos de regra do ajuste de hora (spec 126, conjunto fechado do WF) que têm texto próprio; qualquer outro cai no genérico. */
const ADJUSTMENT_CODES = [
  'ADJUSTMENT_INVERTED', 'ADJUSTMENT_TOO_LONG', 'ADJUSTMENT_IN_FUTURE', 'NOTE_REQUIRED', 'NOTE_TOO_LONG', 'ADJUSTMENT_OUT_OF_RANGE', 'ADJUSTMENT_TOO_OLD',
  'ADJUSTMENT_OVERLAP', 'OCCURRENCE_NOT_OWNED', 'UNKNOWN_OCCURRENCE', 'ADJUSTMENT_ID_CONFLICT', 'ADJUSTMENT_NOT_FOUND', 'ADJUSTMENT_ALREADY_DECIDED',
  'ADJUSTMENT_SAME_ACTOR', 'PERIOD_CLOSED', 'PRAZO_AJUSTE', 'OCCURRENCE_NOT_FOUND',
];

/** Chave de i18n do erro de lançar/decidir/ver espelho. O `code` estável decide; a frase do servidor nunca é mostrada. */
export function adjustmentErrorKey(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.code && ADJUSTMENT_CODES.includes(err.code)) return `adminPresenceTime.errors.${err.code}`;
    if (err.status === 503 || err.code === 'UPSTREAM_UNAVAILABLE') return 'adminPresenceTime.errors.unavailable';
  }
  return 'adminPresenceTime.errors.generic';
}

/** Códigos do fechar/reabrir o período (spec 126 F8) com texto próprio; qualquer outro cai no genérico. */
const PERIOD_CODES = ['PERIOD_NOT_OPEN', 'PERIOD_NOT_CLOSED', 'REOPEN_SAME_ACTOR', 'REOPEN_NOT_REQUESTED', 'PERIOD_CLOSED'];

export function periodErrorKey(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.code && PERIOD_CODES.includes(err.code)) return `adminPresenceTime.errors.${err.code}`;
    if (err.status === 503 || err.code === 'UPSTREAM_UNAVAILABLE') return 'adminPresenceTime.errors.unavailable';
  }
  return 'adminPresenceTime.errors.generic';
}
