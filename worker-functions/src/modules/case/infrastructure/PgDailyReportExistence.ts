/**
 * PgDailyReportExistence — "esta guarda já tem informe?" (change reporte-diario-pendente-om-cifra, D840). Dono do conceito: `daily_reports`
 * (UNIQUE (worker_id, slot_id, on_date)); nada é copiado nem gravado aqui. Só ids e datas entram e saem: nenhuma coluna do relato é lida.
 * Sempre por `withActorContext` (a RLS do informe exige contexto; em job é o `systemContextMiddleware` da rota).
 */
import type { Pool } from 'pg';
import { DatabaseConnection } from '@shared/database/DatabaseConnection';
import { withActorContext } from '@shared/database/actorContext';
import type { DailyReportExistence } from '../application/ports/CoordinationAlertPorts';

export class PgDailyReportExistence implements DailyReportExistence {
  private poolMemo?: Pool;

  constructor(pool?: Pool) {
    this.poolMemo = pool;
  }

  private get pool(): Pool {
    this.poolMemo ??= DatabaseConnection.getInstance().getPool();
    return this.poolMemo;
  }

  async submittedKeys(guards: ReadonlyArray<{ workerId: string; slotId: string; onDate: string }>): Promise<Set<string>> {
    if (guards.length === 0) return new Set();
    return withActorContext(this.pool, async (client) => {
      const res = await client.query<{ worker_id: string; slot_id: string; on_date: string }>(
        `SELECT r.worker_id, r.slot_id, to_char(r.on_date, 'YYYY-MM-DD') AS on_date
           FROM daily_reports r
           JOIN unnest($1::uuid[], $2::uuid[], $3::date[]) AS g(worker_id, slot_id, on_date)
             ON g.worker_id = r.worker_id AND g.slot_id = r.slot_id AND g.on_date = r.on_date`,
        [guards.map((g) => g.workerId), guards.map((g) => g.slotId), guards.map((g) => g.onDate)],
      );
      return new Set(res.rows.map((r) => `${r.worker_id}|${r.slot_id}|${r.on_date}`));
    });
  }
}
