import twilio from 'twilio';
import { DatabaseConnection } from '@shared/database/DatabaseConnection';
import { IsTestOtpGuardedVerify } from '@modules/auth/application/IsTestOtpGuard';
import { PgOtpChallengeService } from '@modules/auth/infrastructure/PgOtpChallengeService';
import { TwilioAuthTemplateSender } from '@modules/auth/infrastructure/TwilioAuthTemplateSender';
import { TwilioVerifyOtpAdapter } from '@modules/auth/infrastructure/TwilioVerifyOtpAdapter';
import { TwilioVerifyService } from '@modules/auth/infrastructure/TwilioVerifyService';
import { lazyPool } from '@shared/db/lazyPool';
import { GuardedOtpChallengePort, VERIFY_PHONE_LIMITS, type OtpSendControls } from '@modules/auth/application/GuardedOtpChallengePort';
import {
  DEFAULT_OTP_COUNTRY_DAILY_MAX,
  DEFAULT_OTP_FOREIGN_DAILY_MAX,
  OtpCountryCeiling,
  positiveIntOr,
} from '@modules/auth/application/OtpCountryCeiling';
import { createPgRateLimitStore } from '@shared/rateLimit/PgRateLimitStore';
import type { Options } from 'express-rate-limit';
import { PgOtpSendLedger } from '@modules/auth/infrastructure/PgOtpSendLedger';
import type { OtpChallengePort } from '@modules/auth/ports/OtpChallengePort';

/** Teto global diário de envios de OTP (G2). Em Cloud Run (`K_SERVICE`) é OBRIGATÓRIO: ausente ou inválido derruba o boot —
 *  a revisão nova não sobe e a anterior segue servindo. Fora do Cloud Run (dev, jest), 1000. */
export function dailyMaxFrom(env: NodeJS.ProcessEnv): number {
  const raw = env.OTP_GLOBAL_DAILY_MAX;
  const n = raw === undefined ? NaN : Number(raw);
  if (Number.isInteger(n) && n > 0) return n;
  if (env.K_SERVICE) throw new Error('OTP_GLOBAL_DAILY_MAX must be a positive integer');
  return 1000;
}

/** Pepper do HMAC da chave do teto por telefone (`rate_limit_counters`): sem ele, sha256(telefone) se inverte por força bruta.
 *  Mesma política do teto global: em Cloud Run (`K_SERVICE`) ausente ou curto (< 32 chars) derruba o boot — a revisão nova não
 *  sobe e a anterior segue servindo. Fora dele (dev, jest) vale um valor fixo que NÃO é segredo. */
export function phonePepperFrom(env: NodeJS.ProcessEnv): string {
  const raw = env.OTP_PHONE_PEPPER;
  if (raw && raw.length >= 32) return raw;
  if (env.K_SERVICE) throw new Error('OTP_PHONE_PEPPER must be set (at least 32 characters)');
  return 'dev-only-otp-phone-pepper-not-a-secret';
}

const MIN = 60_000;
const DAY = 24 * 60 * MIN;
/** Store de contador em `rate_limit_counters` (sem tabela nova) com a janela do limitador (o store lê `windowMs` no `init`). */
const windowed = (prefix: string, windowMs: number, pepper?: string) => {
  const store = createPgRateLimitStore(prefix, pepper);
  store.init({ windowMs } as Options);
  return store;
};

/** Tetos de volume do OTP (D873/DS-8): por país e total estrangeiro (env, padrão 10/30), por telefone no `verify`. */
export function sendControlsFrom(env: NodeJS.ProcessEnv): OtpSendControls {
  const pepper = phonePepperFrom(env);
  return {
    ceiling: new OtpCountryCeiling(
      windowed('otp-ddi', DAY),
      windowed('otp-foreign', DAY),
      positiveIntOr(env.OTP_COUNTRY_DAILY_MAX, DEFAULT_OTP_COUNTRY_DAILY_MAX, 'OTP_COUNTRY_DAILY_MAX'),
      positiveIntOr(env.OTP_FOREIGN_DAILY_MAX, DEFAULT_OTP_FOREIGN_DAILY_MAX, 'OTP_FOREIGN_DAILY_MAX'),
    ),
    phoneLimits: { inWindow: windowed('otp-phone-win', 15 * MIN, pepper), perDay: windowed('otp-phone-day', DAY, pepper), ...VERIFY_PHONE_LIMITS },
  };
}

/**
 * Ponto ÚNICO que escolhe o adapter do OTP (D758). Código próprio (`PgOtpChallengeService` + template de autenticação) quando o
 * template (`TWILIO_AUTH_TEMPLATE_CONTENT_SID`) e o pepper (`OTP_HMAC_PEPPER`) existem; senão, o plano B (Twilio Verify). Troca por
 * configuração, sem mudar chamador: claim, vínculo e verificação do celular falam só com o port. Os dois adapters saem
 * envoltos no `GuardedOtpChallengePort` (destino válido, teto diário global `OTP_GLOBAL_DAILY_MAX`, teto por país e por telefone).
 */
export function createOtpChallengePort(env: NodeJS.ProcessEnv = process.env): OtpChallengePort {
  const dailyMax = dailyMaxFrom(env);
  const controls = sendControlsFrom(env);
  // Pool preguiçoso: montar o port no boot não abre conexão nem exige banco (no ramo Verify isso seria comportamento novo).
  const ledger = new PgOtpSendLedger(lazyPool());
  const contentSid = env.TWILIO_AUTH_TEMPLATE_CONTENT_SID;
  const accountSid = env.TWILIO_ACCOUNT_SID;
  const authToken = env.TWILIO_AUTH_TOKEN;
  if (contentSid && env.OTP_HMAC_PEPPER && accountSid && authToken) {
    const sender = new TwilioAuthTemplateSender(twilio(accountSid, authToken), {
      contentSid,
      fromNumber: env.TWILIO_WHATSAPP_NUMBER,
      messagingServiceSid: env.TWILIO_MESSAGING_SERVICE_SID,
    });
    return new GuardedOtpChallengePort(new PgOtpChallengeService(DatabaseConnection.getInstance().getPool(), sender), ledger, 'own', dailyMax, controls);
  }
  return new GuardedOtpChallengePort(
    new TwilioVerifyOtpAdapter(new IsTestOtpGuardedVerify(new TwilioVerifyService())), ledger, 'verify', dailyMax, controls,
  );
}
