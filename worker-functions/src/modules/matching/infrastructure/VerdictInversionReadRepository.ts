/**
 * VerdictInversionReadRepository (spec 116, T309, D-16 / D-23 / D-25)
 *
 * Inversão = o humano (painel) contrariou o veredito do motor. Leitura derivada, nada é gravado:
 *   1) recibos ANALYZED do motor cujo card moveu ou manteve (o mais recente de cada par worker canônico × vaga);
 *   2) worker canônico por `resolveCanonicalWorkerId`, um decisor só (nenhuma consulta reescreve a cadeia de merge);
 *   3) PRIMEIRA movimentação de etapa HUMANA depois do recibo (`actorSourceSql(changed_by) = 'admin_panel'`, nunca
 *      "preenchido"); é inversão se `NOT_QUALIFIED` e sai de REJECTED, ou `QUALIFIED` e entra em REJECTED.
 * O `changed_by` cru não sai da consulta: só a origem derivada. Consumidor único: scripts/inversoes-semana.ts.
 */
import type { Pool, PoolClient } from 'pg';
import { actorSourceSql } from '@shared/audit/actorSource';
import { resolveCanonicalWorkerId } from '@shared/database/resolveCanonicalWorkerId';
import type { PrescreeningEventOutcome } from '../domain/prescreeningEventContract';

/** Os `card_outcome` que moveram ou mantiveram o card; recibos `SKIPPED_*` ficam fora. */
export const VERDICT_CARD_OUTCOMES = [
  'CARD_MOVED',
  'CARD_SAME_STAGE',
  'CARD_KEPT_HIGHER_STAGE',
] as const satisfies readonly PrescreeningEventOutcome[];

const REJECTED = 'REJECTED';

export interface VerdictInversion {
  session_id: string;
  worker_id: string;
  job_posting_id: string;
  engine_verdict: 'QUALIFIED' | 'NOT_QUALIFIED';
  verdict_received_at: string;
  stage_change_id: string;
  old_value: string | null;
  new_value: string;
  origem: string;
  reason_category: string | null;
  inverted_at: Date;
}

interface ReceiptRow { session_id: string; worker_id: string; job_posting_id: string; verdict: string | null; received_at: string }
type MoveRow = Omit<VerdictInversion, 'engine_verdict' | 'verdict_received_at' | 'inverted_at'> & { inverted_at: Date };

export const HUMAN_MOVE_AFTER_RECEIPT_SQL = `
  SELECT p.session_id, p.worker_id, p.job_posting_id, h.id AS stage_change_id, h.old_value, h.new_value,
         ${actorSourceSql('h.changed_by')} AS origem, h.reason_category, h.created_at AS inverted_at
    FROM unnest($1::uuid[], $2::uuid[], $3::uuid[], $4::timestamptz[]) AS p(session_id, worker_id, job_posting_id, received_at)
    JOIN LATERAL (
      SELECT h.* FROM worker_job_application_stage_history h
        JOIN worker_job_applications wja ON wja.id = h.application_id
       WHERE wja.worker_id = p.worker_id AND wja.job_posting_id = p.job_posting_id
         AND h.field_name = 'application_funnel_stage'
         AND h.created_at > p.received_at
         AND ${actorSourceSql('h.changed_by')} = 'admin_panel'
       ORDER BY h.created_at, h.id LIMIT 1
    ) h ON true`;

export async function listVerdictInversions(db: Pool | PoolClient): Promise<VerdictInversion[]> {
  const receipts = await db.query<ReceiptRow>(
    // received_at como texto: o JS trunca microssegundos e a régua `h.created_at > received_at` é exata.
    `SELECT session_id, worker_id, job_posting_id, verdict, received_at::text AS received_at
       FROM prescreening_event_receipt
      WHERE event_type = 'ANALYZED' AND source = 'engine' AND card_outcome = ANY($1::text[])
      ORDER BY occurred_at, received_at, event_id`,
    [VERDICT_CARD_OUTCOMES],
  );

  const canonical = new Map<string, string | null>();
  for (const { worker_id } of receipts.rows) {
    if (!canonical.has(worker_id)) canonical.set(worker_id, await resolveCanonicalWorkerId(db, worker_id));
  }

  // Ordenado do mais antigo ao mais novo: a última escrita de cada par é o recibo mais recente.
  const latest = new Map<string, ReceiptRow & { worker_id: string }>();
  for (const r of receipts.rows) {
    const worker = canonical.get(r.worker_id);
    if (worker) latest.set(`${worker}|${r.job_posting_id}`, { ...r, worker_id: worker });
  }
  const pairs = [...latest.values()].filter((r) => r.verdict === 'QUALIFIED' || r.verdict === 'NOT_QUALIFIED');
  if (pairs.length === 0) return [];

  const moves = await db.query<MoveRow>(HUMAN_MOVE_AFTER_RECEIPT_SQL, [
    pairs.map((p) => p.session_id),
    pairs.map((p) => p.worker_id),
    pairs.map((p) => p.job_posting_id),
    pairs.map((p) => p.received_at),
  ]);

  const bySession = new Map(pairs.map((p) => [p.session_id, p]));
  const out: VerdictInversion[] = [];
  for (const m of moves.rows) {
    const p = bySession.get(m.session_id)!;
    const contradicts = p.verdict === 'NOT_QUALIFIED'
      ? m.old_value === REJECTED && m.new_value !== REJECTED
      : m.new_value === REJECTED && m.old_value !== REJECTED;
    if (contradicts) {
      out.push({ ...m, engine_verdict: p.verdict as VerdictInversion['engine_verdict'], verdict_received_at: p.received_at });
    }
  }
  return out;
}
