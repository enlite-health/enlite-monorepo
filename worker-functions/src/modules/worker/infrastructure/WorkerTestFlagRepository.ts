import type { Pool } from 'pg';
import { withActorContext } from '@shared/database/actorContext';
import type { ActorContext } from '@shared/audit/actorSource';

export type TestFlagUpdateResult = {
  isTest: boolean;
  /** true só quando ESTA chamada gravou `phone_verification_waived_at` (antes era NULL). */
  waiverGranted: boolean;
};

/**
 * Marca/desmarca um worker como conta de teste. Retorna null se o worker não existe (ou foi absorvido num merge).
 *
 * Ao MARCAR, grava também a dispensa de celular verificado (`phone_verification_waived_at`, só se NULL), na mesma
 * transação: conta is_test nunca recebe OTP (IsTestOtpGuard — teste não toca canal real), então sem a dispensa ela
 * ficaria para sempre com `phone_unverified` e nunca viraria REGISTERED. Decisão do Gabriel, 15/12/2026.
 * O gatilho da migration 594 só aceita escrever a marca com `enlite.merge_in_progress = 'on'` (mesma porta do
 * `WorkerPhoneMergeService.moveVerificationFields`): ligada LOCAL à transação, só em volta deste UPDATE.
 */
export async function updateTestFlag(
  pool: Pool,
  workerId: string,
  isTest: boolean,
  actor?: ActorContext | null,
): Promise<TestFlagUpdateResult | null> {
  if (!isTest) {
    // Desmarcar NÃO desfaz a dispensa: estado gravado não volta (e o gatilho da 594 recusa tirar a marca).
    const result = await pool.query<{ is_test: boolean }>(
      'UPDATE workers SET is_test = $2, updated_at = NOW() WHERE id = $1 AND merged_into_id IS NULL RETURNING is_test',
      [workerId, isTest],
    );
    if (result.rows.length === 0) return null;
    return { isTest: result.rows[0].is_test, waiverGranted: false };
  }

  return withActorContext(
    pool,
    async (client) => {
      const current = await client.query<{ waived_at: Date | null }>(
        'SELECT phone_verification_waived_at AS waived_at FROM workers WHERE id = $1 AND merged_into_id IS NULL FOR UPDATE',
        [workerId],
      );
      if (current.rows.length === 0) return null;
      await client.query(`SELECT set_config('enlite.merge_in_progress', 'on', true)`);
      const result = await client.query<{ is_test: boolean }>(
        `UPDATE workers
            SET is_test = true, updated_at = NOW(),
                phone_verification_waived_at = COALESCE(phone_verification_waived_at, NOW())
          WHERE id = $1
          RETURNING is_test`,
        [workerId],
      );
      await client.query(`SELECT set_config('enlite.merge_in_progress', 'off', true)`);
      return { isTest: result.rows[0].is_test, waiverGranted: current.rows[0].waived_at === null };
    },
    actor,
  );
}
