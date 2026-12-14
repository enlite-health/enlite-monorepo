import * as admin from 'firebase-admin';
import type { Pool } from 'pg';
import { logger } from '@shared/logging';
import type { TokenCipher } from '../ports/WorkerDeviceRepository';

/** O recorte do `admin.messaging()` usado aqui (o teste injeta um dublê). */
export interface ReminderMessagingLike { send(message: Record<string, unknown>): Promise<string> }

/** Mesmo formato do `IReminderPush` do módulo notification (tipado por estrutura: módulos não se importam). */
export type ReminderPushOutcome = 'sent' | 'no_device' | 'failed';

/**
 * Push VISÍVEL do lembrete do pré-screening: título/corpo fixos e curtos + `data.url` do chat. Nenhum dado clínico, nome ou telefone.
 * Lê o token do aparelho ATIVO em `worker_devices` (cifrado com KMS). Token nunca vai a log: em falha só o nome do erro e o código FCM.
 */
export class FcmReminderPushSender {
  constructor(
    private readonly pool: Pool,
    private readonly cipher: Pick<TokenCipher, 'decrypt'>,
    private readonly messaging: () => ReminderMessagingLike = () => admin.messaging() as unknown as ReminderMessagingLike,
  ) {}

  async sendToActiveDevice(workerId: string, message: { title: string; body: string; url: string }): Promise<ReminderPushOutcome> {
    const { rows } = await this.pool.query<{ fcm_token_enc: string | null }>(
      `SELECT fcm_token_enc FROM worker_devices WHERE worker_id = $1 AND status = 'ativo' AND fcm_token_enc IS NOT NULL`,
      [workerId],
    );
    if (!rows[0]) return 'no_device';
    try {
      const token = await this.cipher.decrypt(rows[0].fcm_token_enc as string);
      await this.messaging().send({
        token,
        notification: { title: message.title, body: message.body },
        data: { url: message.url },
        android: { priority: 'high' },
      });
      return 'sent';
    } catch (error) {
      const code = (error as { code?: string }).code;
      logger.warn({ errorName: error instanceof Error ? error.name : 'error', fcmCode: typeof code === 'string' ? code : undefined, workerId }, '[prescreening-reminder] push recusado');
      return 'failed';
    }
  }
}
