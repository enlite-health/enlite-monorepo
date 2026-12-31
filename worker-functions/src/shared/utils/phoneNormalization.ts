import { COUNTRY_CALLING_CODES } from './countryCallingCodes';

/**
 * Phone normalization utilities for Argentinian phone numbers.
 * Extracted from the deprecated import-utils.ts during upload feature removal (2026-04-23).
 * Used by Talentum sync/prescreening flows and admin worker lookup.
 */

/** '+' explícito e DDI diferente de 54: E.164 de outro país (a regra legada de 10 dígitos → '549…' não se aplica). */
const isForeignE164 = (raw: string | null | undefined, digits: string): boolean =>
  String(raw).trim().startsWith('+') && !digits.startsWith('54');

/**
 * Normaliza telefones argentinos para o formato canônico 549XXXXXXXXXX.
 *
 * Regras (baseadas nos dados reais das planilhas):
 *   10 dígitos  → falta prefixo país+móvel → prepend '549'
 *                 ex: 1151265663 → 5491151265663
 *   11 dígitos começando com '54' → falta o '9' do móvel → insert '9' depois de '54'
 *                 ex: 54111265663 → 549111265663
 *   12 dígitos começando com '54' mas não '549' → mesmo caso
 *                 ex: 541151265663 → 5491151265663
 *   13 dígitos começando com '549' → já correto
 *   Outros (8, 9, 14+) → strip only, retorna como está (formato incomum/erro de dado)
 *
 * Com '+' e dígitos que NÃO começam com '54' o número é de outro país (E.164 explícito): devolve os dígitos como estão, sem
 * prefixar '549' (change app-prestador-entrada-e-celular-internacional, DS-5). Sem '+', ou com '+54', nada mudou.
 */
export function normalizePhoneAR(phone: string | null | undefined): string {
  if (!phone) return '';
  const digits = String(phone).replace(/\D/g, '');
  if (!digits) return '';
  if (isForeignE164(phone, digits)) return digits;

  if (digits.length === 10) {
    return '549' + digits;
  }
  if (digits.length === 11 && digits.startsWith('54')) {
    // ex: 54111265663 → 549 + 111265663
    return '549' + digits.slice(2);
  }
  if (digits.length === 12 && digits.startsWith('54') && !digits.startsWith('549')) {
    // ex: 541151265663 → 549 + 1151265663
    return '549' + digits.slice(2);
  }
  if (digits.length === 13 && digits.startsWith('549')) {
    return digits; // já correto
  }

  // Comprimentos incomuns (8, 9, 14+): retorna dígitos sem formatação
  return digits;
}

/**
 * Inverso de normalizePhoneAR: devolve o número NACIONAL, sem o código de país.
 *
 * Existe porque sistemas de terceiro guardam o país num campo próprio (select box)
 * e esperam só o número nacional no campo de telefone. Mandar o E.164 inteiro faz
 * o país virar parte do número — foi o que aconteceu com o espelho do Ana Care:
 * 85 de 777 enfermeiras ficaram com '549...' no campo `telefono`, e todas as 85
 * eram registros criados por nós (medido em 10/08/2026; 87% da base deles é
 * nacional de 10 dígitos).
 *
 * Regras (espelham normalizePhoneAR, na direção contrária):
 *   13 dígitos começando com '549' → tira '549'  → 10 dígitos (ex: 5491151265663 → 1151265663)
 *   12 dígitos começando com '549' → tira '549'  →  9 dígitos (interior)
 *   12 dígitos começando com '54' (não '549')    → tira '54' → 10 dígitos
 *   11 dígitos começando com '54' (não '549')    → tira '54' →  9 dígitos
 *   Qualquer outro caso                          → só dígitos, inalterado
 *
 * Conservador de propósito: só remove quando o que sobra tem comprimento nacional
 * plausível (9 ou 10). Número curto/estrangeiro/malformado passa intacto — melhor
 * espelhar como está do que mutilar um dado que não entendemos.
 */
export function toNationalAR(phone: string | null | undefined): string {
  if (!phone) return '';
  const digits = String(phone).replace(/\D/g, '');
  if (!digits) return '';

  if (digits.startsWith('549') && (digits.length === 13 || digits.length === 12)) {
    return digits.slice(3);
  }
  if (digits.startsWith('54') && !digits.startsWith('549')
      && (digits.length === 12 || digits.length === 11)) {
    return digits.slice(2);
  }

  return digits;
}

/**
 * Gera todas as variantes de formato de um número de telefone
 * que podem estar armazenadas no banco de dados.
 *
 * O banco pode ter números em formatos históricos variados:
 *   - 549XXXXXXXXXX (13 dígitos, canônico Buenos Aires)
 *   - 549XXXXXXXXX  (12 dígitos, canônico interior)
 *   - XXXXXXXXXX    (10 dígitos, local Buenos Aires sem prefixo)
 *   - 54XXXXXXXXXX  (12 dígitos, sem o 9 do móvel)
 *   - Os dígitos exatos como foram digitados (fallback)
 *
 * Retorna array de candidatos únicos para uso em WHERE phone = ANY($1).
 */
export function generatePhoneCandidates(phone: string): string[] {
  const digits = phone.replace(/\D/g, '');
  if (!digits) return [];
  // Estrangeiro com '+': só os dígitos e '+dígitos', nenhuma variante AR (549…) que acharia a ficha de outra pessoa.
  if (isForeignE164(phone, digits)) return digits.length >= 7 ? [digits, `+${digits}`] : [];

  const candidates = new Set<string>();
  candidates.add(digits); // inclui sempre os dígitos exatos (fallback)

  const canonical = normalizePhoneAR(digits);
  if (canonical) candidates.add(canonical);

  // Para canonical de 13 dígitos (formato Buenos Aires: 549XXXXXXXXXX)
  if (canonical.length === 13 && canonical.startsWith('549')) {
    const local = canonical.slice(3);       // 10 dígitos: XXXXXXXXXX
    candidates.add(local);
    candidates.add('54' + local);           // 12 dígitos: 54XXXXXXXXXX (sem o 9)
  }

  // Para canonical de 12 dígitos (formato interior: 549XXXXXXXXX)
  if (canonical.length === 12 && canonical.startsWith('549')) {
    const local = canonical.slice(3);       // 9 dígitos
    candidates.add(local);
    candidates.add('54' + local);           // 11 dígitos: 54XXXXXXXXX
  }

  // Filtra candidatos muito curtos (ruído)
  const digitVariants = Array.from(candidates).filter(c => c.length >= 7);

  // Para cada variante dígito-only, também emite versão com prefixo '+'.
  // Os dados podem estar salvos no banco em qualquer um dos dois formatos
  // (ex.: contatos vindos de WhatsApp/Twilio costumam ter '+', mas Talentum
  // sync salva sem). O ANY($1) então cobre os dois universos.
  return digitVariants.concat(digitVariants.map(c => '+' + c));
}

/** Celular BR em E.164 sem '+': 55 + DDD (2 dígitos, 11-99) + 9 + 8 dígitos = 13 dígitos. Outro formato → ''. */
export function normalizePhoneBR(phone: string | null | undefined): string {
  const digits = String(phone ?? '').replace(/\D/g, '');
  return /^55[1-9][1-9]9\d{8}$/.test(digits) ? digits : '';
}

/**
 * Forma GRAVADA em `workers.phone` (D-E, DS-5): AR/BR em dígitos, como sempre; outro país `+<dígitos>`, o '+' é a marca que impede o
 * SQL e o TS de aplicar a regra legada de 10 dígitos. Sem '+', ou com '+54': o corpo de `normalizePhoneAR`, byte a byte.
 */
export function toStoredPhone(e164: string): string {
  const digits = e164.replace(/\D/g, '');
  if (isForeignE164(e164, digits) && !digits.startsWith('55')) return `+${digits}`;
  return normalizePhoneAR(e164);
}

export type OtpPhoneClass =
  | { ok: true; country: 'AR' | 'BR'; e164: string }
  | { ok: true; country: 'INTL'; ddi: string; e164: string }
  | { ok: false; error: 'INVALID_PHONE' | 'PHONE_COUNTRY_NOT_SUPPORTED' };

const INVALID: OtpPhoneClass = { ok: false, error: 'INVALID_PHONE' };

/** DDI = prefixo MAIS LONGO (3, 2, 1 dígitos) que está na tabela de DDIs geográficos. */
const ddiOf = (digits: string): string | undefined =>
  [3, 2, 1].map((n) => digits.slice(0, n)).find((p) => p.length > 0 && COUNTRY_CALLING_CODES.has(p));

/**
 * Argentine mobile: 549 + area code + subscriber = 10 national digits, and an area code is 11, 2xx or 3xx. Anything else is a typo
 * (repeated country code `54954…`, local prefix `54915…`, missing area code). Measured in prd on 31/12: 513 of 513 verified phones match.
 */
const AR_MOBILE = /^549(11|[23]\d)\d{8}$/;

const fromAr = (digits: string): OtpPhoneClass => {
  const ar = normalizePhoneAR(digits);
  return AR_MOBILE.test(ar) ? { ok: true, country: 'AR', e164: `+${ar}` } : INVALID;
};

const fromBr = (digits: string): OtpPhoneClass => {
  const br = normalizePhoneBR(digits);
  return br ? { ok: true, country: 'BR', e164: `+${br}` } : INVALID;
};

/**
 * Destino de OTP (D-E revoga o G1 da D825: qualquer país com DDI geográfico). Dono da regra: DS-5.
 *   com '+' → internacional: 54 e 55 pelas regras de sempre; outro DDI, 8..15 dígitos totais, E.164 sem reescrever.
 *   sem '+' → legado (app antigo), a regra de hoje: AR/BR; `54…` de comprimento errado = INVALID_PHONE; resto = PHONE_COUNTRY_NOT_SUPPORTED.
 */
export function classifyOtpPhone(phone: string): OtpPhoneClass {
  const digits = phone.replace(/\D/g, '');
  if (phone.trim().startsWith('+')) {
    const ddi = ddiOf(digits);
    if (!ddi || digits.length > 15) return INVALID;
    if (ddi === '54') return fromAr(digits);
    if (ddi === '55') return fromBr(digits);
    return digits.length >= 8 ? { ok: true, country: 'INTL', ddi, e164: `+${digits}` } : INVALID;
  }
  if (digits.length < 10 || digits.length > 15) return INVALID;
  if (digits.startsWith('55')) return fromBr(digits);
  const ar = fromAr(digits);
  if (ar.ok) return ar;
  return digits.startsWith('54') ? INVALID : { ok: false, error: 'PHONE_COUNTRY_NOT_SUPPORTED' };
}

/** Form to store for a phone the person typed, or null when it can never receive a code: an invalid phone is never saved. */
export function toValidStoredPhone(phone: string | null | undefined): string | null {
  const c = classifyOtpPhone(phone ?? '');
  return c.ok ? toStoredPhone(c.e164) : null;
}

/** Destino já em E.164 (telefone GRAVADO da ficha, no decorator do teto). */
export const isAllowedOtpDestination = (e164: string): boolean => classifyOtpPhone(e164).ok;

/**
 * Dica do celular da ficha para o app (código do país + 4 últimos dígitos): o telefone inteiro nunca sai. `null` quando o número
 * gravado não classifica (o chamador trata como "sem dica" e não oferece o claim).
 */
export function phoneHint(stored: string | null | undefined): { countryCode: string; last4: string } | null {
  const digits = String(stored ?? '').replace(/\D/g, '');
  if (!digits) return null;
  const c = classifyOtpPhone(String(stored).trim().startsWith('+') ? `+${digits}` : `+${normalizePhoneAR(digits)}`);
  if (!c.ok) return null;
  const countryCode = c.country === 'INTL' ? `+${c.ddi}` : c.country === 'AR' ? '+54' : '+55';
  return { countryCode, last4: c.e164.slice(-4) };
}
