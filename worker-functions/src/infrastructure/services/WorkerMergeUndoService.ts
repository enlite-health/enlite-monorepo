/**
 * WorkerMergeUndoService
 *
 * Desfaz um merge a partir do seu ID de auditoria: restaura o absorvido ao
 * estado exato pré-merge (snapshot) e carimba QUEM desfez na auditoria.
 * Extraído de WorkerPhoneMergeService para manter o serviço ≤400 linhas.
 *
 * Idempotente: se já desfeito, retorna alreadyUndone=true sem regravar undo.
 */

import type { Pool } from 'pg';
import { withActorContext } from '@shared/database/actorContext';
import { logger } from '@shared/logging';
import type { UndoAuditContext } from '../../application/dedup/DedupTypes';
import { restoreSnapshot } from './WorkerMergeSnapshotService';
import { recordUndoAudit } from './WorkerMergeAuditWriter';

const log = logger.child({ source: 'WorkerMergeUndoService' });

export async function undoMergeTx(
  pool: Pool,
  mergeAuditId: number | bigint,
  undoAudit?: UndoAuditContext,
): Promise<{ survivorId: string; absorbedId: string; alreadyUndone: boolean }> {
  const auditRes = await pool.query<{ survivor_id: string; absorbed_id: string }>(
    `SELECT survivor_id, absorbed_id FROM worker_merge_audit WHERE id = $1`,
    [mergeAuditId],
  );
  if (auditRes.rows.length === 0) {
    throw new Error(`worker_merge_audit id=${mergeAuditId} não encontrado`);
  }
  const { survivor_id: survivorId, absorbed_id: absorbedId } = auditRes.rows[0];

  // The identity of the request goes into the transaction: the itinerary tables refuse a session without a country.
  const { alreadyUndone } = await withActorContext(pool, async (client) => {
    // Undo reinsere WJAs no absorvido (BEFORE INSERT em trg_enforce_worker_registered).
    // O absorvido costuma estar INCOMPLETE_REGISTER → guard abortaria a transação de undo.
    // Restaurar dado pré-merge não é postulação nova → bypassa o guard só nesta tx (mig 229).
    await client.query(`SET LOCAL app.bypass_registered_guard = 'on'`);

    const result = await restoreSnapshot(client, { mergeAuditId, survivorId, absorbedId });

    // Carimba QUEM desfez — só quando houve reversão real (não em no-op idempotente).
    if (!result.alreadyUndone) {
      // Gives the survivor back the device this merge revoked (same transaction, so revoked_at = audit created_at).
      // A device that already confirmed the wipe, or a survivor with a newer active device, stays as it is.
      await client.query(
        `UPDATE worker_devices
            SET status = 'ativo', revoked_at = NULL, revoked_reason = NULL
          WHERE worker_id = $1 AND revoked_reason = 'substituido' AND wiped_at IS NULL
            AND revoked_at = (SELECT created_at FROM worker_merge_audit WHERE id = $2)
            AND NOT EXISTS (SELECT 1 FROM worker_devices WHERE worker_id = $1 AND status = 'ativo')`,
        [survivorId, mergeAuditId],
      );
      await recordUndoAudit(client, mergeAuditId, undoAudit ?? {});
      // Desfaz a união das PESSOAS (iam) feita por este merge — só com reversão real,
      // na mesma transação, antes do COMMIT.
      await client.query('SELECT iam.unmerge_person($1)', [mergeAuditId]);
    }
    return result;
  });

  // AUDIT: log do undo (Cloud Logging — fora do alcance de quem mexe no DB).
  log.info({
    msg: 'merge_undone',
    mergeAuditId: String(mergeAuditId),
    survivorId,
    absorbedId,
    alreadyUndone,
    undone_by: undoAudit?.undoneBy ?? 'system',
    undone_by_email: undoAudit?.undoneByEmail ?? null,
    undo_ip_address: undoAudit?.ipAddress ?? null,
    undo_request_id: undoAudit?.requestId ?? null,
  });

  return { survivorId, absorbedId, alreadyUndone };
}
