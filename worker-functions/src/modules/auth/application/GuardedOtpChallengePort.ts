import { logger, safeErrorFields } from '@shared/logging';
import { isAllowedOtpDestination } from '@shared/utils/phoneNormalization';
import {
  OTP_CHANNEL_UNAVAILABLE,
  OTP_COUNTRY_NOT_SUPPORTED,
  OTP_RATE_LIMITED,
  type OtpChallengePort,
  type OtpCheckInput,
  type OtpCheckOutcome,
  type OtpPurpose,
  type OtpStartInput,
} from '../ports/OtpChallengePort';
import type { OtpSendLedgerPort } from '../ports/OtpSendLedgerPort';
import { shouldSuppressOtp } from './IsTestOtpGuard';
import type { CounterStore, OtpCountryCeiling } from './OtpCountryCeiling';

/** Teto por telefone do adapter Verify (paridade com `PgOtpChallengeService`: 3 por 15 min, 10 por 24 h). Chave = E.164. */
export interface PhoneSendLimits { inWindow: CounterStore; perDay: CounterStore; windowMax: number; dayMax: number }
export const VERIFY_PHONE_LIMITS = { windowMax: 3, dayMax: 10 } as const;
export interface OtpSendControls { ceiling?: OtpCountryCeiling; phoneLimits?: PhoneSendLimits }

/**
 * Decorator do OTP (G2 + D873): barra destino inválido (DDI inexistente/não geográfico), aplica o teto global diário e o teto
 * por país/total estrangeiro (DS-8), e, só no adapter `verify`, o teto por telefone, em volta de QUALQUER adapter, instalado
 * no ponto único `createOtpChallengePort`. Não muda o contrato do port. Suprimido (FR-95) não conta em nenhum teto.
 * Ordem: destino → suprimido? → teto global → teto por país → teto por telefone (verify). Conta → envia → grava, sem lock (na virada do teto passam no máximo os starts simultâneos). Falha ao gravar
 * depois do envio NÃO derruba (o código já saiu). Suprimido (FR-95) não conta no teto, mas é gravado.
 */
export class GuardedOtpChallengePort implements OtpChallengePort {
  constructor(
    private readonly inner: OtpChallengePort,
    private readonly ledger: OtpSendLedgerPort,
    private readonly adapter: 'own' | 'verify',
    private readonly dailyMax: number,
    private readonly controls: OtpSendControls = {},
  ) {}

  /** Teto por telefone do `verify` (o `own` já conta em `otp_challenges`). Devolve o que desfazer se o envio falhar. */
  private async acquirePhone(e164: string): Promise<(() => Promise<void>) | null> {
    const lim = this.controls.phoneLimits;
    if (this.adapter !== 'verify' || !lim) return null;
    const undo = async () => { await lim.inWindow.decrement(e164); await lim.perDay.decrement(e164); };
    if ((await lim.inWindow.increment(e164)).totalHits > lim.windowMax) { await lim.inWindow.decrement(e164); throw new Error(OTP_RATE_LIMITED); }
    if ((await lim.perDay.increment(e164)).totalHits > lim.dayMax) { await undo(); throw new Error(OTP_RATE_LIMITED); }
    return undo;
  }

  /** Desfaz os contadores sem trocar o erro: um `release` que também falha é logado e o ORIGINAL (do envio) sobe. Cada passo roda mesmo se o anterior falhou. */
  private async rollback(...steps: Array<() => Promise<void> | undefined>): Promise<void> {
    for (const step of steps) {
      try { await step(); } catch (secondary) {
        logger.child({ source: 'GuardedOtpChallengePort:rollback' }).warn({ msg: 'otp_counter_rollback_failed', ...safeErrorFields(secondary) });
      }
    }
  }

  async start(input: OtpStartInput): Promise<{ challengeId: string }> {
    if (!isAllowedOtpDestination(input.phoneE164)) throw new Error(OTP_COUNTRY_NOT_SUPPORTED);
    const suppressed = shouldSuppressOtp(input.ctx);
    if (!suppressed) {
      const sent = await this.ledger.sentToday();
      if (sent >= this.dailyMax) {
        logger.child({ source: 'GuardedOtpChallengePort:start' }).warn({ msg: 'otp_global_ceiling_reached', sent, dailyMax: this.dailyMax });
        throw new Error(OTP_CHANNEL_UNAVAILABLE);
      }
    }
    const ceiling = suppressed ? undefined : this.controls.ceiling;
    let ceilingDay: string | undefined;
    if (ceiling) {
      const v = await ceiling.tryAcquire(input.phoneE164);
      if (v.allowed) ceilingDay = v.day;
      else {
        logger.child({ source: 'GuardedOtpChallengePort:start' }).warn({ msg: 'otp_country_ceiling_reached', ddi: v.ddi, cap: v.cap, scope: v.scope });
        throw new Error(OTP_COUNTRY_NOT_SUPPORTED);
      }
    }
    let undoPhone: (() => Promise<void>) | null = null;
    try {
      if (!suppressed) undoPhone = await this.acquirePhone(input.phoneE164);
    } catch (err) {
      await this.rollback(() => ceiling?.release(input.phoneE164, ceilingDay));
      throw err;
    }
    let out: { challengeId: string };
    try {
      out = await this.inner.start(input);
    } catch (err) {
      await this.rollback(() => ceiling?.release(input.phoneE164, ceilingDay), () => undoPhone?.());
      throw err;
    }
    try {
      await this.ledger.record({
        challengeId: out.challengeId,
        adapter: this.adapter,
        purpose: input.purpose,
        requesterUid: input.requesterUid,
        targetWorkerId: this.adapter === 'verify' ? input.workerId : null,
        suppressed,
      });
    } catch (err) {
      logger.child({ source: 'GuardedOtpChallengePort:start' }).warn({ msg: 'otp_send_event_record_failed', ...safeErrorFields(err) });
    }
    return out;
  }

  check(input: OtpCheckInput): Promise<OtpCheckOutcome> {
    return this.inner.check(input);
  }

  cancel(input: { workerId: string; purpose: OtpPurpose }): Promise<void> {
    return this.inner.cancel(input);
  }
}
