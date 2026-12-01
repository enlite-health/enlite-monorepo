import { classifyOtpPhone } from '@shared/utils/phoneNormalization';

/**
 * Contador de janela fixa (o `PgRateLimitStore` já serve; aqui só o que o teto usa). A chave é hasheada pelo store,
 * então DDI/dia/telefone nunca vão crus ao banco.
 */
export interface CounterStore {
  increment(key: string): Promise<{ totalHits: number }>;
  decrement(key: string): Promise<void>;
}

export const DEFAULT_OTP_COUNTRY_DAILY_MAX = 10;
export const DEFAULT_OTP_FOREIGN_DAILY_MAX = 30;

/** Inteiro positivo ou o padrão (env ausente, vazia, 0, negativa ou lixo não derruba o boot nem vira "sem teto"). */
export function positiveIntOr(raw: string | undefined, fallback: number): number {
  const n = raw === undefined || raw.trim() === '' ? NaN : Number(raw);
  return Number.isInteger(n) && n > 0 ? n : fallback;
}

export type CeilingVerdict = { allowed: true } | { allowed: false; ddi: string; cap: number; scope: 'country' | 'foreign' };

/** Dia de Buenos Aires (AAAA-MM-DD): o teto zera à meia-noite da operação, não do UTC. */
const dayBuenosAires = (d: Date): string =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' }).format(d);

/**
 * Teto diário do OTP por país (DDI) e do total estrangeiro (D873/DS-8: anti SMS pumping). Só DDI ∉ {54, 55} conta:
 * AR e BR seguem só com o teto global. Estourou → `blocked` e o contador volta (tentativa barrada não conta).
 * Erro do store sobe: falha fechada.
 */
export class OtpCountryCeiling {
  constructor(
    private readonly perCountry: CounterStore,
    private readonly foreign: CounterStore,
    private readonly countryMax: number,
    private readonly foreignMax: number,
    private readonly now: () => Date = () => new Date(),
  ) {}

  private keys(e164: string): { ddi: string; countryKey: string; foreignKey: string } | null {
    const c = classifyOtpPhone(e164);
    if (!c.ok || c.country !== 'INTL') return null;
    const day = dayBuenosAires(this.now());
    return { ddi: c.ddi, countryKey: `otp-ddi:${c.ddi}:${day}`, foreignKey: `otp-foreign:${day}` };
  }

  async tryAcquire(e164: string): Promise<CeilingVerdict> {
    const k = this.keys(e164);
    if (!k) return { allowed: true };
    if ((await this.perCountry.increment(k.countryKey)).totalHits > this.countryMax) {
      await this.perCountry.decrement(k.countryKey);
      return { allowed: false, ddi: k.ddi, cap: this.countryMax, scope: 'country' };
    }
    if ((await this.foreign.increment(k.foreignKey)).totalHits > this.foreignMax) {
      await this.foreign.decrement(k.foreignKey);
      await this.perCountry.decrement(k.countryKey);
      return { allowed: false, ddi: k.ddi, cap: this.foreignMax, scope: 'foreign' };
    }
    return { allowed: true };
  }

  /** O envio falhou depois de contado: ninguém recebeu código, o contador volta. */
  async release(e164: string): Promise<void> {
    const k = this.keys(e164);
    if (!k) return;
    await this.perCountry.decrement(k.countryKey);
    await this.foreign.decrement(k.foreignKey);
  }
}
