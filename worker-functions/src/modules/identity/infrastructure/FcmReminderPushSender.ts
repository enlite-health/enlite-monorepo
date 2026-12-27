import * as admin from 'firebase-admin';
import type { Pool } from 'pg';
import { logger } from '@shared/logging';
import type { TokenCipher } from '../ports/WorkerDeviceRepository';
import type { ReminderPushOutcome } from '@modules/notification';

/** O recorte do `admin.messaging()` usado aqui (o teste injeta um dublê). */
export interface ReminderMessagingLike { send(message: Record<string, unknown>): Promise<string> }

/** Códigos do FCM que passam sozinhos (5xx/indisponibilidade). Os demais `messaging/*` (token inválido/não registrado, argumento inválido...) são permanentes. */
const TRANSIENT_FCM_CODES = new Set(['messaging/internal-error', 'messaging/server-unavailable', 'messaging/unknown-error']);

/** Permanente só quando o FCM respondeu com um código `messaging/*` fora da lista acima; rede (`app/network-*`, ECONNRESET...) e o resto repetem. */
function isPermanentFcmFailure(code: unknown): boolean {
  return typeof code === 'string' && code.startsWith('messaging/') && !TRANSIENT_FCM_CODES.has(code);
}

/**
 * Push VISÍVEL do lembrete do pré-screening: título/corpo fixos e curtos + `data.url` do chat. Nenhum dado clínico, nome ou telefone.
 * Lê o token do aparelho ATIVO em `worker_devices` (cifrado com KMS). Token nunca vai a log: em falha só o nome do erro e o código FCM. Falha: `failed` (permanente) × `transient` (repetir).
 */
export class FcmReminderPushSender {
  constructor(
    private readonly pool: Pool,
    private readonly cipher: Pick<TokenCipher, 'decrypt'>,
    private readonly messaging: () => ReminderMessagingLike = () => admin.messaging() as unknown as ReminderMessagingLike,
    private readonly logLabel: string = 'prescreening-reminder',
  ) {}

  /**
   * `data` replaces the default `{ url }`; `tag` makes a new Android notification replace the previous one with the same tag;
   * `bodyLocKey` names an app string resource Android shows as the body, in the device language.
   */
  async sendToActiveDevice(
    workerId: string,
    message: { title: string; body?: string; bodyLocKey?: string; url?: string; data?: Record<string, string>; tag?: string },
  ): Promise<ReminderPushOutcome> {
    const { rows } = await this.pool.query<{ fcm_token_enc: string | null }>(
      `SELECT fcm_token_enc FROM worker_devices WHERE worker_id = $1 AND status = 'ativo' AND fcm_token_enc IS NOT NULL`,
      [workerId],
    );
    if (!rows[0]) return 'no_device';
    let token: string;
    try {
      token = await this.cipher.decrypt(rows[0].fcm_token_enc as string);
    } catch (error) {
      // KMS indisponível não diz nada sobre o aparelho: transitório.
      logger.warn({ errorName: error instanceof Error ? error.name : 'error', workerId }, `[${this.logLabel}] decrypt do token falhou`);
      return 'transient';
    }
    const androidNotification = {
      ...(message.tag ? { tag: message.tag } : {}),
      ...(message.bodyLocKey ? { bodyLocKey: message.bodyLocKey } : {}),
    };
    try {
      await this.messaging().send({
        token,
        notification: { title: message.title, ...(message.body ? { body: message.body } : {}) },
        data: message.data ?? { url: message.url },
        android: { priority: 'high', ...(Object.keys(androidNotification).length ? { notification: androidNotification } : {}) },
      });
      return 'sent';
    } catch (error) {
      const code = (error as { code?: string }).code;
      logger.warn({ errorName: error instanceof Error ? error.name : 'error', fcmCode: typeof code === 'string' ? code : undefined, workerId }, `[${this.logLabel}] push recusado`);
      return isPermanentFcmFailure(code) ? 'failed' : 'transient';
    }
  }
}
