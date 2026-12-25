import type { Pool, PoolClient } from 'pg';
import { excludeDisabledWorkersSql } from '@shared/database/activeWorkerFilter';
import type { ActiveWorkerDevice, WorkerDeviceStatusView } from '../domain/WorkerDevice';
import type {
  ChatPushRecipients,
  RegisteredDevice,
  RegisterDeviceRecord,
  RevokedDeviceView,
  WorkerDeviceRepository,
  WorkerDeviceJoin,
  ReplacedDeviceDirectory,
  DeviceJoin,
  DeviceJoinUndo,
} from '../ports/WorkerDeviceRepository';

/**
 * `worker_devices` (migration 593). Nenhum valor de coluna sensível (chave pública, id da instalação, token) vai a log:
 * este arquivo não importa o logger de propósito. A unicidade do ativo é do índice `uq_worker_devices_ativo_por_worker`.
 * A tabela não tem RLS (como `otp_challenges`): `pool.connect()` cru, sem contexto de ator, é o molde do WF para ela.
 */
export class PgWorkerDeviceRepository implements WorkerDeviceRepository, ChatPushRecipients, WorkerDeviceJoin, ReplacedDeviceDirectory {
  constructor(private readonly pool: Pick<Pool, 'connect' | 'query'>) {}

  async registerReplacingActive(record: RegisterDeviceRecord): Promise<RegisteredDevice> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      // `other_device` sai do PRÓPRIO UPDATE que revoga (nunca de leitura separada): só é true se a linha desligada era
      // de OUTRA instalação. A comparação é no banco, entre UUIDs (maiúscula/minúscula do app não conta).
      const replaced = await client.query<{ id: string; other_device: boolean }>(
        `UPDATE worker_devices
            SET status = 'revogado', revoked_at = NOW(), revoked_reason = 'substituido'
          WHERE worker_id = $1 AND status = 'ativo'
          RETURNING id, installation_id <> $2::uuid AS other_device`,
        [record.workerId, record.installationId],
      );
      const inserted = await client.query<{ id: string }>(
        `INSERT INTO worker_devices (worker_id, installation_id, public_key, fcm_token_enc)
         VALUES ($1, $2, $3, $4) RETURNING id`,
        [record.workerId, record.installationId, record.publicKey, record.fcmTokenEnc],
      );
      await client.query('COMMIT');
      return {
        deviceId: inserted.rows[0].id,
        replacedDeviceId: replaced.rows[0]?.id ?? null,
        replacedPrevious: replaced.rows.some((r) => r.other_device === true),
      };
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async findActive(workerId: string): Promise<ActiveWorkerDevice | null> {
    const { rows } = await this.pool.query<{ id: string; installation_id: string; public_key: string }>(
      `SELECT id, installation_id, public_key FROM worker_devices WHERE worker_id = $1 AND status = 'ativo'`,
      [workerId],
    );
    return rows[0] ? { deviceId: rows[0].id, installationId: rows[0].installation_id, publicKey: rows[0].public_key } : null;
  }

  async revokeActive(workerId: string, operatorUid: string): Promise<RevokedDeviceView | null> {
    const { rows } = await this.pool.query<{ id: string; fcm_token_enc: string | null }>(
      `UPDATE worker_devices
          SET status = 'revogado', revoked_at = NOW(), revoked_by = $2, revoked_reason = 'operador'
        WHERE worker_id = $1 AND status = 'ativo'
        RETURNING id, fcm_token_enc`,
      [workerId, operatorUid],
    );
    return rows[0] ? { deviceId: rows[0].id, fcmTokenEnc: rows[0].fcm_token_enc } : null;
  }

  async confirmWipe(workerId: string, installationId: string): Promise<boolean> {
    const { rowCount } = await this.pool.query(
      `UPDATE worker_devices SET wiped_at = NOW()
        WHERE id = (SELECT id FROM worker_devices
                     WHERE worker_id = $1 AND installation_id = $2 AND wiped_at IS NULL
                     ORDER BY registered_at DESC LIMIT 1)`,
      [workerId, installationId],
    );
    return (rowCount ?? 0) > 0;
  }

  async findStatus(workerId: string): Promise<WorkerDeviceStatusView> {
    // Uma consulta: o EXISTS do ativo + a última linha revogada por operador. O nome vem de `users.display_name` por
    // subconsulta (molde: `TherapeuticProjectRepository`, created_by_name); `revoked_by` (uid) não sai desta função.
    const { rows } = await this.pool.query<{
      has_active: boolean;
      revoked_at: Date | null;
      wiped_at: Date | null;
      requested_by_name: string | null;
    }>(
      `SELECT EXISTS (SELECT 1 FROM worker_devices WHERE worker_id = $1 AND status = 'ativo') AS has_active,
              r.revoked_at,
              r.wiped_at,
              (SELECT u.display_name FROM users u WHERE u.firebase_uid = r.revoked_by) AS requested_by_name
         FROM (SELECT 1) AS um
         LEFT JOIN LATERAL (
           SELECT revoked_at, wiped_at, revoked_by FROM worker_devices
            WHERE worker_id = $1 AND revoked_reason = 'operador'
            ORDER BY revoked_at DESC, id DESC
            LIMIT 1
         ) AS r ON TRUE`,
      [workerId],
    );
    const row = rows[0];
    return {
      hasActiveDevice: row?.has_active === true,
      lastOperatorRevocation: row?.revoked_at
        ? {
            revokedAt: row.revoked_at.toISOString(),
            wipedAt: row.wiped_at ? row.wiped_at.toISOString() : null,
            requestedByName: row.requested_by_name ?? null,
          }
        : null,
    };
  }

  async revokeExtraOnJoin(tx: PoolClient, join: DeviceJoin): Promise<number> {
    // Without a requester session (operator merge) the most recently registered active device is the one in use.
    const { rowCount } = await tx.query(
      `UPDATE worker_devices
          SET status = 'revogado', revoked_at = NOW(), revoked_reason = 'substituido'
        WHERE id IN (SELECT id FROM worker_devices
                      WHERE worker_id IN ($1, $2) AND status = 'ativo'
                      ORDER BY ($3::boolean AND worker_id = $1) DESC, registered_at DESC, id
                     OFFSET 1)`,
      [join.survivorId, join.absorbedId, join.survivorIsRequester],
    );
    return rowCount ?? 0;
  }

  async restoreAfterJoinUndo(tx: PoolClient, undo: DeviceJoinUndo): Promise<{ reactivated: number; keptRevoked: number }> {
    const params = [undo.survivorId, undo.absorbedId, undo.mergeAuditId];
    // The join ran in one transaction, so what it revoked has revoked_at = audit created_at.
    const reactivated = await tx.query(
      `UPDATE worker_devices d
          SET status = 'ativo', revoked_at = NULL, revoked_reason = NULL
        WHERE d.worker_id IN ($1, $2) AND d.revoked_reason = 'substituido' AND d.wiped_at IS NULL
          AND d.revoked_at = (SELECT created_at FROM worker_merge_audit WHERE id = $3)
          AND NOT EXISTS (SELECT 1 FROM worker_devices a WHERE a.worker_id = d.worker_id AND a.status = 'ativo')
          -- Same phone under the other account: wiping or blocking that row since the join covers this one too.
          AND NOT EXISTS (SELECT 1 FROM worker_devices p, worker_merge_audit m
                           WHERE m.id = $3 AND p.worker_id IN ($1, $2) AND p.installation_id = d.installation_id
                             AND (p.wiped_at >= m.created_at
                                  OR (p.revoked_reason = 'operador' AND p.revoked_at >= m.created_at)))`,
      params,
    );
    const kept = await tx.query<{ total: number }>(
      `SELECT COUNT(*)::int AS total FROM worker_devices d, worker_merge_audit m
        WHERE m.id = $3 AND d.worker_id IN ($1, $2) AND d.status = 'revogado'
          AND (d.revoked_at >= m.created_at OR d.wiped_at >= m.created_at)`,
      params,
    );
    return { reactivated: reactivated.rowCount ?? 0, keptRevoked: kept.rows[0].total };
  }

  async findReplaced(workerId: string, installationId: string): Promise<{ publicKey: string; revokedAt: Date } | null> {
    // Only a login replacement, judged on the phone's latest row. Anything that looks lost, erased or coming from an
    // account join is out: after a join the pending ids belong to the absorbed worker and would be refused.
    // shortcut: scans the merge snapshots (one row per merge), index the payload if that table grows large.
    const { rows } = await this.pool.query<{ public_key: string; revoked_at: Date }>(
      `SELECT r.public_key, r.revoked_at
         FROM (SELECT * FROM worker_devices WHERE worker_id = $1 AND installation_id = $2
                ORDER BY registered_at DESC, id LIMIT 1) r
        WHERE r.revoked_reason = 'substituido' -- implies revoked; an active phone has no reason
          AND NOT EXISTS (SELECT 1 FROM worker_devices b
                           WHERE (b.worker_id = $1 OR b.installation_id = $2)
                             AND ((b.revoked_reason = 'operador' AND b.revoked_at >= r.revoked_at)
                                  OR (b.installation_id = $2 AND b.wiped_at >= r.revoked_at)))
          AND NOT EXISTS (SELECT 1 FROM worker_merge_audit m
                           WHERE m.survivor_id = $1 AND m.undone_at IS NULL AND m.created_at = r.revoked_at)
          AND NOT EXISTS (SELECT 1 FROM worker_merge_snapshots s
                           WHERE s.undone_at IS NULL
                             AND s.payload->'fk_rows'->'worker_devices:worker_id' @> jsonb_build_array(jsonb_build_object('id', r.id)))`,
      [workerId, installationId],
    );
    return rows[0] ? { publicKey: rows[0].public_key, revokedAt: rows[0].revoked_at } : null;
  }

  async findAuthUid(workerId: string): Promise<string | null> {
    const { rows } = await this.pool.query<{ auth_uid: string }>(`SELECT auth_uid FROM workers WHERE id = $1`, [workerId]);
    return rows[0]?.auth_uid ?? null;
  }

  async findWorkersWithPushOf(personId: string): Promise<string[]> {
    const { rows } = await this.pool.query<{ worker_id: string }>(
      `SELECT d.worker_id
         FROM worker_devices d JOIN workers w ON w.id = d.worker_id
        WHERE w.auth_uid IN (SELECT iam.person_login_uids($1::uuid))
          AND d.status = 'ativo' AND d.fcm_token_enc IS NOT NULL
          AND ${excludeDisabledWorkersSql('w')}`,
      [personId],
    );
    return rows.map((r) => r.worker_id);
  }

  async personExists(personId: string): Promise<boolean> {
    const { rows } = await this.pool.query<{ found: boolean }>(`SELECT iam.person_root($1::uuid) IS NOT NULL AS found`, [personId]);
    return rows[0]?.found === true;
  }
}
