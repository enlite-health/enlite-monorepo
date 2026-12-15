/**
 * Régua D217 (vínculo verificável) em fragmentos únicos (spec 106, DF-6 / DF-16 b).
 * Dono: o convite de vaga (`VacancyInviteGuard`) e o convite de apresentação leem DAQUI; nenhum escreve cópia.
 * `w` é o alias de `workers`.
 */

/** Sinais do telefone argentino: tira tudo que não é dígito/+ e exige prefixo 54. Fonte do SQL e da função TS. */
export const AR_PHONE_STRIP = '[^0-9+]';
export const AR_PHONE_PREFIX = '^\\+?54';

/** C1: a pessoa entregou o dado e aceitou o aviso (self-cadastro); ficha importada nunca. */
export const hasLinkSql = (w: string): string =>
  `((${w}.lgpd_consent_at IS NOT NULL OR ${w}.terms_accepted_at IS NOT NULL OR ${w}.privacy_accepted_at IS NOT NULL)
    AND COALESCE(${w}.email, '') NOT ILIKE '%@enlite.import' AND COALESCE(${w}.auth_uid, '') NOT LIKE 'base1import%')`;

/** C2, sinal 1: `'AR'` no banco é DEFAULT, não medição — só vale junto do sinal 2. */
export const countryArSql = (w: string): string => `(${w}.country = 'AR')`;

/** C2, sinal 2 sobre uma expressão de telefone (ex.: `w.phone`). */
export const phoneArSql = (expr: string): string =>
  `(regexp_replace(COALESCE(${expr}, ''), '${AR_PHONE_STRIP}', '', 'g') ~ '${AR_PHONE_PREFIX}')`;

/** Mesma classificação do `phoneArSql`, em TS (para o número decifrado). */
export function isArPhone(phone: string | null | undefined): boolean {
  return new RegExp(AR_PHONE_PREFIX).test((phone ?? '').replace(new RegExp(AR_PHONE_STRIP, 'g'), ''));
}
