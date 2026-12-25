/**
 * WorkerPhoneMergeReparent
 *
 * Gera as queries de reparent de FK worker_id para todas as tabelas filho.
 * Separado de WorkerPhoneMergeHelpers para manter cada arquivo ≤ 400 linhas.
 *
 * Estratégias:
 *   'update'        → UPDATE simples (sem unique constraint problemática)
 *   'upsert_delete' → Para tabelas com unique(fk_column) ou unique(fk_column, X):
 *                     deleta conflitos antes de reparentar, depois limpa o absorvido.
 *
 * A lista de tabelas é descoberta dinamicamente por WorkerPhoneMergeFkDiscovery
 * (information_schema do banco conectado). Não há lista hardcoded neste arquivo.
 *
 * Multi-FK por tabela:
 *   Se uma tabela tiver múltiplas colunas apontando para workers(id) (ex:
 *   worker_id + reviewed_by_worker_id), cada coluna gera seu próprio conjunto de
 *   queries independentemente. Isso garante que não sobre FK órfã em nenhuma coluna.
 */

import type { FkTableInfo } from './WorkerPhoneMergeFkDiscovery';

export interface ReparentQuery {
  sql: string;
  params: unknown[];
  description: string;
}

/**
 * Colunas que o reaponte precisa zerar NA MESMA instrução que troca a FK, por tabela.
 *
 * whatsapp_bulk_dispatch_logs.phone — migration 475 criou `CHECK (phone IS NULL) NOT VALID`:
 * NOT VALID poupa as linhas antigas (telefone em claro, anteriores a 25/09/2026) até o primeiro
 * UPDATE nelas. O reaponte É um UPDATE, então toda ficha antiga com disparo em massa derrubava a
 * transação inteira do merge (vínculo self-service: 0 sucessos em 14–26/10/2026). A coluna é
 * deprecada e sem leitor (openspec/changes/mensageria-pii-e-retencao/design.md): zerar aqui só
 * iguala a linha reaparentada às novas. Tabela fora deste mapa gera SQL byte a byte igual ao de antes.
 */
export const REPARENT_EXTRA_SET: Readonly<Record<string, string>> = {
  whatsapp_bulk_dispatch_logs: 'phone = NULL',
};

/** Request and change log carry the outgoing worker in one composite key: each UPDATE alone would break it (migration 627). */
export const DEFER_REQUEST_KEY = 'SET CONSTRAINTS picl_request_fk DEFERRED';
export const CHECK_REQUEST_KEY = 'SET CONSTRAINTS picl_request_fk IMMEDIATE';

/** Applications first: the triggers of assignment and absence require the application to already belong to the new owner. */
function applicationsFirst(a: string, b: string): number {
  return Number(b === 'worker_job_applications') - Number(a === 'worker_job_applications');
}

/**
 * `worker_devices` allows one active row per worker (partial unique index, invisible to the constraint discovery).
 * Before moving the rows, keep only the device in use: the survivor's when the survivor is the account making the
 * request (the app signs every call with that account's active device), otherwise the most recently registered one.
 */
function keepOneActiveDevice(survivorId: string, absorbedId: string, executedBy: string | null): ReparentQuery {
  return {
    sql: `UPDATE worker_devices
             SET status = 'revogado', revoked_at = NOW(), revoked_reason = 'substituido'
           WHERE id IN (
             SELECT d.id FROM worker_devices d JOIN workers w ON w.id = d.worker_id
              WHERE d.worker_id IN ($1, $2) AND d.status = 'ativo'
              ORDER BY (w.id = $1 AND w.auth_uid IS NOT DISTINCT FROM $3) DESC, d.registered_at DESC, d.id
             OFFSET 1)`,
    params:      [survivorId, absorbedId, executedBy],
    description: 'revoke:worker_devices:extra_active',
  };
}

function reparentSetClause(table: string, col: string): string {
  const extra = REPARENT_EXTRA_SET[table];
  return extra ? `${col} = $1, ${extra}` : `${col} = $1`;
}

/**
 * Gera todas as queries de reparent em ordem de execução segura,
 * com base na lista de FKs descobertas dinamicamente.
 *
 * Para tabelas N:1 com unique(fk_column, col):
 *   1. DELETE do absorvido os registros que o sobrevivente já tem (evita duplicate key)
 *   2. UPDATE fk_column = survivorId WHERE fk_column = absorbedId
 *
 * Para tabelas 1:1 com unique(fk_column) apenas:
 *   1. UPDATE fk_column = survivorId WHERE fk_column = absorbedId
 *        AND NOT EXISTS (survivor já tem linha) — move apenas se sobrevivente está vazio
 *   2. DELETE FROM tabela WHERE fk_column = absorbedId — limpa qualquer restante
 *
 * Para tabelas sem unique em fk_column:
 *   1. UPDATE simples
 */
export function buildReparentQueries(
  survivorId: string,
  absorbedId: string,
  discoveredFks: FkTableInfo[],
  executedBy: string | null = null,
): ReparentQuery[] {
  const queries: ReparentQuery[] = [];
  if (discoveredFks.some((f) => f.table === 'worker_devices')) {
    queries.push(keepOneActiveDevice(survivorId, absorbedId, executedBy));
  }

  for (const cfg of [...discoveredFks].sort((a, b) => applicationsFirst(a.table, b.table))) {
    const col = cfg.fk_column;

    if (cfg.strategy === 'update') {
      queries.push({
        sql:         `UPDATE ${cfg.table} SET ${reparentSetClause(cfg.table, col)} WHERE ${col} = $2`,
        params:      [survivorId, absorbedId],
        description: `reparent:update:${cfg.table}:${col}`,
      });
      continue;
    }

    // strategy === 'upsert_delete'
    const isOneToOne = cfg.unique_cols.length === 1 && cfg.unique_cols[0] === col;

    if (isOneToOne) {
      // Tabela 1:1: move somente se o sobrevivente ainda não tem linha
      queries.push({
        sql: `UPDATE ${cfg.table}
              SET ${reparentSetClause(cfg.table, col)}
              WHERE ${col} = $2
                AND NOT EXISTS (
                  SELECT 1 FROM ${cfg.table} WHERE ${col} = $1
                )`,
        params:      [survivorId, absorbedId],
        description: `reparent:1to1_move_if_empty:${cfg.table}:${col}`,
      });
      // Apaga qualquer linha remanescente do absorvido (coberta pelo sobrevivente)
      queries.push({
        sql:         `DELETE FROM ${cfg.table} WHERE ${col} = $1`,
        params:      [absorbedId],
        description: `reparent:1to1_cleanup:${cfg.table}:${col}`,
      });
    } else {
      // Tabela N:1 com unique(fk_column, col): ex blacklist unique(worker_id, reason)
      // Passo 1: remove do absorvido as linhas que o sobrevivente já cobre
      const conflictCols = cfg.unique_cols.filter(c => c !== col);
      if (conflictCols.length > 0) {
        const joinCond = conflictCols.map(c => `a.${c} = s.${c}`).join(' AND ');
        queries.push({
          sql: `DELETE FROM ${cfg.table} a
                USING ${cfg.table} s
                WHERE a.${col} = $1
                  AND s.${col} = $2
                  AND ${joinCond}`,
          params:      [absorbedId, survivorId],
          description: `reparent:Nto1_dedup_conflicts:${cfg.table}:${col}`,
        });
      }
      // Passo 2: reparent das linhas restantes do absorvido
      queries.push({
        sql:         `UPDATE ${cfg.table} SET ${reparentSetClause(cfg.table, col)} WHERE ${col} = $2`,
        params:      [survivorId, absorbedId],
        description: `reparent:Nto1_update:${cfg.table}:${col}`,
      });
    }
  }

  return queries;
}
