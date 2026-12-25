/**
 * resolveWorkerByAuthUid — ficha VIVA (`id` + `status`) do uid do token, para leitura em SQL dentro de `withActorContext`.
 *
 * Conta ABSORVIDA numa união mantém o seu `auth_uid`: segue a corrente por `resolveCanonicalWorkerId` (C-47/FR-91) e o
 * `status` que vale é o do sobrevivente. Corrente irresolvível (ciclo) → mantém a linha do uid (fail-open, como
 * `findByAuthUid`; o resolver loga o warn). Uid sem ficha → `null`. O que fazer com `DISABLED` é do chamador.
 */
import type { Pool, PoolClient } from 'pg';
import { resolveCanonicalWorkerId } from './resolveCanonicalWorkerId';

export async function resolveWorkerByAuthUid(db: Pool | PoolClient, authUid: string): Promise<{ id: string; status: string } | null> {
  const found = await db.query<{ id: string; status: string; merged_into_id: string | null }>(
    'SELECT id, status, merged_into_id FROM workers WHERE auth_uid = $1 LIMIT 1',
    [authUid],
  );
  const row = found.rows[0];
  if (!row) return null;
  if (row.merged_into_id == null) return row;
  const canonicalId = await resolveCanonicalWorkerId(db, row.id);
  if (canonicalId == null || canonicalId === row.id) return row;
  const canonical = await db.query<{ status: string }>('SELECT status FROM workers WHERE id = $1::uuid', [canonicalId]);
  return canonical.rows[0] ? { id: canonicalId, status: canonical.rows[0].status } : row;
}
