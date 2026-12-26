/**
 * WorkerMergeSnapshotService
 *
 * Captura snapshot completo do worker absorvido ANTES de qualquer mutação,
 * persiste em worker_merge_snapshots, e restaura (undo) atomicamente.
 *
 * Por que snapshot é necessário:
 *   O reparent com estratégia upsert_delete DELETA linhas do absorvido que
 *   colidem com o sobrevivente (ex.: worker_documents 1:1). Sem snapshot,
 *   essas linhas se perdem para sempre. O snapshot é a ÚNICA fonte de verdade
 *   para restaurar o estado exato pré-merge.
 *
 * Estrutura do payload JSONB:
 *   {
 *     worker_row: { ...todas as colunas de workers... },
 *     fk_rows:   { "<table>": [ ...linhas WHERE fk_column = absorbedId... ] }
 *   }
 *
 * Idempotência do undo:
 *   Se undone_at IS NOT NULL, o undo já foi executado — retorna sem fazer nada.
 */

import type { PoolClient } from 'pg';
import { logger, reportError } from '@shared/logging';
import type { FkTableInfo } from './WorkerPhoneMergeFkDiscovery';
import { CHECK_REQUEST_KEY, DEFER_REQUEST_KEY } from './WorkerPhoneMergeReparent';
import { handBackItineraryApplications } from '../../modules/matching/infrastructure/handBackItineraryApplications';
import { clearNoticesOfUndoneMerge } from '../../modules/worker/infrastructure/clearNoticesOfUndoneMerge';
import { documentsRowForSnapshot, takeBackInheritedDocuments } from '../../modules/worker/infrastructure/WorkerMergeDocumentFill';
import { disable, recalculateInTransaction } from '../../modules/worker/infrastructure/WorkerStatusTransitions';

const log = logger.child({ source: 'WorkerMergeSnapshotService' });

// ── Tipos públicos ─────────────────────────────────────────────────────────

export interface MergeSnapshotPayload {
  worker_row: Record<string, unknown>;
  fk_rows: Record<string, Record<string, unknown>[]>;
  /** The survivor's own documents row, which the merge fills. Absent in snapshots older than that. */
  survivor_documents_row?: Record<string, unknown> | null;
}

// ── Captura ────────────────────────────────────────────────────────────────

/**
 * Captura o estado completo do absorvido dentro de uma transação já aberta.
 * Persiste em worker_merge_snapshots e retorna o ID do snapshot.
 *
 * DEVE ser chamado ANTES de qualquer UPDATE/DELETE na transação de merge.
 */
export async function captureSnapshot(
  client: PoolClient,
  params: { mergeAuditId: bigint | number; survivorId: string; absorbedId: string; discoveredFks: FkTableInfo[] },
): Promise<string> {
  const { mergeAuditId, survivorId, absorbedId, discoveredFks } = params;

  // 1. Captura a linha completa do worker absorvido
  const workerRes = await client.query<Record<string, unknown>>(
    `SELECT * FROM workers WHERE id = $1::uuid`,
    [absorbedId],
  );
  const workerRow = workerRes.rows[0] ?? {};

  // 2. Captura todas as linhas FK do absorvido por tabela
  const fkRows: Record<string, Record<string, unknown>[]> = {};

  for (const fk of discoveredFks) {
    try {
      const fkRes = await client.query<Record<string, unknown>>(
        `SELECT * FROM ${fk.table} WHERE ${fk.fk_column} = $1::uuid`,
        [absorbedId],
      );
      if (fkRes.rows.length > 0) {
        fkRows[`${fk.table}:${fk.fk_column}`] = fkRes.rows;
      }
    } catch (err) {
      // Tabela pode não existir (drift de schema) — não interrompe o snapshot
      const e = err instanceof Error ? err : new Error(String(err));
      log.warn({
        msg: 'snapshot_fk_table_skip',
        table: fk.table,
        fk_column: fk.fk_column,
        reason: e.message,
      });
    }
  }

  const survivorDocuments = await documentsRowForSnapshot(client, survivorId);
  const payload: MergeSnapshotPayload = { worker_row: workerRow, fk_rows: fkRows, survivor_documents_row: survivorDocuments };

  // 3. Persiste o snapshot
  const snapshotRes = await client.query<{ id: string }>(
    `INSERT INTO worker_merge_snapshots
       (merge_audit_id, absorbed_worker_id, payload)
     VALUES ($1, $2::uuid, $3::jsonb)
     RETURNING id`,
    [mergeAuditId, absorbedId, JSON.stringify(payload)],
  );

  const snapshotId = snapshotRes.rows[0].id;

  log.info({
    msg: 'snapshot_captured',
    snapshotId,
    absorbedId,
    tables_captured: Object.keys(fkRows).length,
    fk_rows_total: Object.values(fkRows).reduce((s, rows) => s + rows.length, 0),
  });

  return snapshotId;
}

// ── Restauração (undo) ─────────────────────────────────────────────────────

/**
 * Restaura o estado do absorvido a partir do snapshot, dentro de uma transação.
 *
 * Ordem de operações:
 *   1. Verifica idempotência: se undone_at IS NOT NULL, retorna sem fazer nada.
 *   2. Limpa merged_into_id do absorvido (reativa o worker).
 *   3. Restaura a linha de workers para o estado exato do snapshot.
 *   4. Para cada tabela FK no snapshot:
 *      - Remove linhas que foram reparentadas (worker_id = survivorId) SE vieram do absorvido
 *      - Re-insere as linhas originais do absorvido (com worker_id = absorbedId)
 *      - Exceção: linhas de OWNER_ONLY_RESTORE e candidaturas ligadas ao itinerário só trocam de dona
 *   `undone_at = NOW()` é gravado ANTES das FKs: é ele que abre fn_worker_merge_moves_owner (migration 627) no undo.
 */
export async function restoreSnapshot(
  client: PoolClient,
  params: {
    mergeAuditId: bigint | number;
    survivorId: string;
    absorbedId: string;
  },
): Promise<{ alreadyUndone: boolean }> {
  const { mergeAuditId, survivorId, absorbedId } = params;

  // 1. Busca o snapshot e verifica idempotência
  const snapRes = await client.query<{
    id: string;
    payload: MergeSnapshotPayload;
    undone_at: Date | null;
  }>(
    `SELECT id, payload, undone_at
     FROM worker_merge_snapshots
     WHERE merge_audit_id = $1
       AND absorbed_worker_id = $2::uuid`,
    [mergeAuditId, absorbedId],
  );

  if (snapRes.rows.length === 0) {
    throw new Error(
      `Snapshot não encontrado para mergeAuditId=${mergeAuditId} absorbedId=${absorbedId}`,
    );
  }

  const snap = snapRes.rows[0];

  if (snap.undone_at != null) {
    log.info({ msg: 'undo_already_done', mergeAuditId, absorbedId, undone_at: snap.undone_at });
    return { alreadyUndone: true };
  }

  // A bytea (the blind indexes) went into the snapshot as the JSON of a Buffer: it goes back as bytes.
  const payload = JSON.parse(JSON.stringify(snap.payload), (_key, value) =>
    (value?.type === 'Buffer' && Array.isArray(value.data) ? Buffer.from(value.data) : value)) as MergeSnapshotPayload;

  // 2. Reativa o absorvido: limpa merged_into_id
  await client.query(
    `UPDATE workers SET merged_into_id = NULL WHERE id = $1::uuid`,
    [absorbedId],
  );

  // 2b. Devolve os campos de identidade únicos movidos no merge: limpa do
  //     SOBREVIVENTE antes de restaurar o absorvido — na ordem inversa, o
  //     restore violaria idx_workers_phone_unique/idx_workers_ana_care_id_unique
  //     (que não filtram merged_into_id). Só limpa quando o valor atual do
  //     sobrevivente é exatamente o que o snapshot guarda para o absorvido
  //     (i.e., veio do move — valor próprio do sobrevivente nunca é tocado).
  await clearMovedFieldsFromSurvivor(client, survivorId, payload.worker_row, mergeAuditId);

  // 2c. O merge libera o phone do casco quando a sobrevivente já tem o dela (o snapshot ainda guarda T). Se, desde então,
  //     outra ficha passou a ter T (ex.: a sobrevivente verificou T), restaurar T violaria idx_workers_phone_unique:
  //     o casco volta com phone NULL e o fato é registrado. O T da outra ficha NUNCA é tocado.
  const workerRow = await withoutHeldPhone(client, absorbedId, payload.worker_row);

  // 3. Restaura a linha completa de workers para o estado do snapshot
  await restoreWorkerRow(client, absorbedId, workerRow);

  // 4. Marca snapshot como desfeito — antes das FKs (ver o contrato acima)
  await client.query(
    `UPDATE worker_merge_snapshots SET undone_at = NOW() WHERE id = $1::uuid`,
    [snap.id],
  );

  // 5. Restaura linhas FK
  await client.query(DEFER_REQUEST_KEY);
  // Applications the itinerary points at change owner first: the triggers of assignment and absence require it. The others wait
  // for their turn: inserted before their encuadre is back, trg_ensure_encuadre_on_wja_insert breaks encuadres_dedup_hash_key.
  const applicationIds = (payload.fk_rows['worker_job_applications:worker_id'] ?? []).map(r => r['id']);
  await handBackItineraryApplications(client, { applicationIds, survivorId, absorbedId });
  for (const [tableKey, rows] of Object.entries(payload.fk_rows)) {
    const [tableName, fkColumn] = tableKey.split(':');
    if (!tableName || !fkColumn) continue;

    await restoreFkRows(client, { tableName, fkColumn, survivorId, absorbedId, rows });
  }
  const tookDocuments = await takeBackInheritedDocuments(client, {
    mergeAuditId, survivorId, absorbedRow: payload.fk_rows['worker_documents:worker_id']?.[0], before: payload.survivor_documents_row,
  });

  await client.query(CHECK_REQUEST_KEY);
  await clearNoticesOfUndoneMerge(client, mergeAuditId);

  // 5b. Status pelo escritor único (DF-9), DEPOIS das FKs: o recálculo lê documentos/áreas já restaurados.
  await restoreStatusAfterUndo(client, absorbedId, payload.worker_row.status);
  if (tookDocuments) await recalculateInTransaction(client, survivorId, { flow: 'MERGE_UNDO' });

  log.info({
    msg: 'snapshot_restored',
    snapshotId: snap.id,
    absorbedId,
    survivorId,
    tables_restored: Object.keys(payload.fk_rows).length,
  });

  return { alreadyUndone: false };
}

// ── Helpers privados ───────────────────────────────────────────────────────

/** Campos que moveUniqueIdentityFields pode ter movido absorvido→sobrevivente. */
const MOVABLE_IDENTITY_COLS = [
  'phone',
  'phone_encrypted',
  'whatsapp_phone_encrypted',
  'ana_care_id',
] as const;

/**
 * Limpa do sobrevivente os campos de identidade cujo valor atual bate com o
 * snapshot do absorvido (ou seja, chegaram lá via move no merge). Deve rodar
 * ANTES de restoreWorkerRow — índices únicos são checados por statement.
 */
async function clearMovedFieldsFromSurvivor(
  client: PoolClient,
  survivorId: string,
  absorbedSnapshotRow: Record<string, unknown>,
  mergeAuditId: bigint | number,
): Promise<void> {
  // `fields_moved` da auditoria é a prova do que o merge MOVEU. Valor igual ao do snapshot não basta: se o merge
  // liberou o casco (sobrevivente já tinha phone) e depois a sobrevivente verificou o MESMO T, o T é dela, não do move.
  const survivorRes = await client.query<Record<string, unknown>>(
    `SELECT ${MOVABLE_IDENTITY_COLS.join(', ')},
            (SELECT fields_moved FROM worker_merge_audit WHERE id = $2) AS fields_moved
     FROM workers WHERE id = $1::uuid FOR UPDATE`,
    [survivorId, mergeAuditId],
  );
  if (survivorRes.rows.length === 0) return;
  const survivorRow = survivorRes.rows[0];
  const movedByMerge = Array.isArray(survivorRow.fields_moved) ? (survivorRow.fields_moved as string[]) : null;

  const colsToClear = MOVABLE_IDENTITY_COLS.filter(col => {
    const snapVal = absorbedSnapshotRow[col];
    if (movedByMerge && !movedByMerge.includes(col)) return false;
    return snapVal != null && survivorRow[col] === snapVal;
  });
  if (colsToClear.length === 0) return;

  await client.query(
    `UPDATE workers
     SET ${colsToClear.map(c => `${c} = NULL`).join(', ')}, updated_at = NOW()
     WHERE id = $1::uuid`,
    [survivorId],
  );

  log.info({ msg: 'undo_moved_fields_cleared', survivorId, cols: colsToClear });
}

/**
 * Se outra ficha tem hoje o phone que o snapshot guarda, devolve a linha do snapshot com phone e phone_encrypted
 * NULL (restaurar colidiria com idx_workers_phone_unique). Sem PII no log: só ids e o fato.
 */
async function withoutHeldPhone(
  client: PoolClient,
  absorbedId: string,
  workerRow: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const snapPhone = workerRow.phone;
  if (snapPhone == null || snapPhone === '') return workerRow;
  const held = await client.query(
    `SELECT 1 FROM workers WHERE phone = $1 AND id <> $2::uuid LIMIT 1`,
    [snapPhone, absorbedId],
  );
  if (held.rows.length === 0) return workerRow;
  log.warn({ msg: 'undo_phone_not_restored', absorbedId, reason: 'phone_held_by_other_worker' });
  return { ...workerRow, phone: null, phone_encrypted: null };
}

/**
 * Restaura a linha de workers via UPDATE SET com os valores do snapshot.
 * Não usa INSERT (o worker ainda existe com merged_into_id populado).
 */
async function restoreWorkerRow(
  client: PoolClient,
  absorbedId: string,
  workerRow: Record<string, unknown>,
): Promise<void> {
  // Exclui colunas geradas/imutáveis que não podem ser escritas diretamente
  // `status` fica de fora (spec 093 DF-9): só o escritor único grava status — ver `restoreStatusAfterUndo`.
  const SKIP_COLS = new Set(['id', 'phone_normalized', 'created_at', 'status']);

  const setClauses: string[] = [];
  const values: unknown[] = [];
  let idx = 1;

  for (const [col, val] of Object.entries(workerRow)) {
    if (SKIP_COLS.has(col)) continue;
    setClauses.push(`${col} = $${idx}`);
    values.push(val);
    idx++;
  }

  if (setClauses.length === 0) return;

  values.push(absorbedId);
  await client.query(
    `UPDATE workers SET ${setClauses.join(', ')} WHERE id = $${idx}::uuid`,
    values,
  );
}

/**
 * DF-9: o snapshot guarda o status, mas o undo não o escreve por fora. Era DISABLED → `disable`;
 * senão `recalculateInTransaction` (eventos enfileirados saem pelo sweep — sem Pub/Sub em escopo).
 */
async function restoreStatusAfterUndo(
  client: PoolClient,
  absorbedId: string,
  snapshotStatus: unknown,
): Promise<void> {
  if (snapshotStatus === 'DISABLED') {
    await disable(client, absorbedId, { flow: 'MERGE_UNDO' });
    return;
  }
  await recalculateInTransaction(client, absorbedId, { flow: 'MERGE_UNDO' });
}

/**
 * Rows the undo must hand back by changing ONLY the owner. Deleting them is refused (daily report, foreign keys) or, worse,
 * cascades: deleting an assignment deletes its absences.
 */
// worker_devices: only the owner goes back, so a later wipe or operator revoke is never overwritten by the snapshot.
const OWNER_ONLY_RESTORE = new Set(['worker_devices', 'daily_reports', 'patient_itinerary_absence', 'patient_itinerary_assignment',
  'patient_itinerary_change_log', 'patient_itinerary_substitution_request', 'patient_itinerary_worker_request', 'worker_notices']);

/**
 * Restaura linhas FK de uma tabela:
 *   - Remove linhas do survivorId que vieram do reparent das linhas do absorvido
 *     (identificadas pelos valores das outras colunas iguais ao snapshot)
 *   - Re-insere as linhas originais do absorvido
 *
 * Para tabelas com strategy upsert_delete, o survivor pode ter a linha
 * (reparentada) OU a linha original (sobrevivente). O undo remove as reparentadas
 * e re-insere as do absorvido. Se o survivor tinha a linha original, ela fica.
 */
async function restoreFkRows(
  client: PoolClient,
  params: {
    tableName: string;
    fkColumn: string;
    survivorId: string;
    absorbedId: string;
    rows: Record<string, unknown>[];
  },
): Promise<void> {
  const { tableName, fkColumn, survivorId, absorbedId, rows } = params;

  if (rows.length === 0) return;

  // Descobre colunas disponíveis na tabela para INSERT seguro. Coluna gerada fica fora: o banco recusa valor nela e a recalcula.
  let availableCols: string[];
  try {
    const colRes = await client.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns
       WHERE table_name = $1 AND table_schema = 'public' AND is_generated = 'NEVER'
       ORDER BY ordinal_position`,
      [tableName],
    );
    availableCols = colRes.rows.map(r => r.column_name);
  } catch {
    log.warn({ msg: 'restore_fk_skip_no_table', table: tableName });
    return;
  }

  for (const row of rows) {
    if (OWNER_ONLY_RESTORE.has(tableName)) {
      const moved = await client.query(
        `UPDATE ${tableName} t SET ${fkColumn} = $1::uuid WHERE t.id = $2::uuid AND t.${fkColumn} = $3::uuid`,
        [absorbedId, row['id'], survivorId],
      );
      if ((moved.rowCount ?? 0) > 0) continue;
      if (tableName === 'worker_devices') continue; // never re-inserted as it was before the merge
      if (tableName === 'worker_notices') continue; // discarded by the retention meanwhile: it does not come back
    }

    // Para cada linha original, tenta remover do survivor (se foi reparentada).
    // Prefere usar o PK (coluna "id") quando disponível — evita falhas de comparação
    // de timestamps (precisão microsegundo vs. milissegundo na serialização JSON).
    // Fallback: usa todas as colunas exceto fkColumn quando não há "id".
    const hasId = availableCols.includes('id') && row['id'] != null;
    const matchClauses: string[] = [];
    const matchVals: unknown[] = [survivorId];

    if (hasId) {
      matchClauses.push(`id = $2`);
      matchVals.push(row['id']);
    } else {
      const otherCols = Object.keys(row).filter(c => c !== fkColumn && availableCols.includes(c));
      otherCols.forEach((c, i) => {
        matchClauses.push(`${c} = $${i + 2}`);
        matchVals.push(row[c]);
      });
    }

    if (matchClauses.length > 0) {
      try {
        await client.query(
          `DELETE FROM ${tableName}
           WHERE ${fkColumn} = $1::uuid
             AND ${matchClauses.join(' AND ')}`,
          matchVals,
        );
      } catch {
        // Ignora se a linha não existir mais
      }
    }

    // Re-insere a linha original do absorvido
    const insertCols = Object.keys(row).filter(c => availableCols.includes(c));
    const insertVals = insertCols.map(c => row[c]);
    const placeholders = insertVals.map((_, i) => `$${i + 1}`).join(', ');

    try {
      await client.query(
        `INSERT INTO ${tableName} (${insertCols.join(', ')})
         VALUES (${placeholders})
         ON CONFLICT DO NOTHING`,
        insertVals,
      );
    } catch (err) {
      const e = err instanceof Error ? err : new Error(String(err));
      reportError(e, {
        source: 'WorkerMergeSnapshotService:restoreFkRows',
        table: tableName,
        absorbedId,
      });
    }
  }
}
