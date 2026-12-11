/**
 * PrescreeningGradesController (spec 116, T307, D-23)
 *
 * GET /api/admin/vacancies/:vacancyId/workers/:workerId/prescreening-grades → perm.require('funnel','read')
 * (a MESMA célula da lista do Kanban). Só leitura; repassa o corpo do serviço sem gravar.
 *   200 { source:'SERVICE', ...corpo }  · 200 { source:'NONE' } (sem recibo do motor)  · 502 { source:'UNAVAILABLE' }
 * Recibo existe e o serviço falha (inclusive 404) = UNAVAILABLE, nunca NONE. Log: só ids.
 */
import { Request, Response } from 'express';
import { z } from 'zod';
import type { Pool } from 'pg';
import { reportError } from '@shared/logging';
import { DatabaseConnection } from '@shared/database/DatabaseConnection';
import { resolveCanonicalWorkerId } from '@shared/database/resolveCanonicalWorkerId';
import { HttpPrescreeningGradesClient, type PrescreeningGradesGateway } from '../../infrastructure/HttpPrescreeningGradesClient';

const IdSchema = z.string().uuid();

// Recibo do motor mais recente entre os workers dados.
const LATEST_ENGINE_RECEIPT = `
  SELECT session_id FROM prescreening_event_receipt
   WHERE job_posting_id = $1 AND event_type = 'ANALYZED' AND source = 'engine' AND worker_id = ANY($2::uuid[])
   ORDER BY occurred_at DESC, received_at DESC LIMIT 1`;

export class PrescreeningGradesController {
  private db?: Pool;
  private gateway?: PrescreeningGradesGateway;

  // Lazy: o router monta o controller sem tocar no banco nem no ambiente.
  constructor(db?: Pool, gateway?: PrescreeningGradesGateway) {
    this.db = db;
    this.gateway = gateway;
  }

  private async sessionOf(jobPostingId: string, workerId: string): Promise<string | null> {
    const db = (this.db ??= DatabaseConnection.getInstance().getPool());
    // 1) acerto direto pelo worker da candidatura: zero chamadas ao decisor de merge.
    const direct = await db.query<{ session_id: string }>(LATEST_ENGINE_RECEIPT, [jobPostingId, [workerId]]);
    if (direct.rows[0]) return direct.rows[0].session_id;
    // 2) só se não houver: resolve os workers distintos dos recibos da vaga (D-23, um decisor só).
    const distinct = await db.query<{ worker_id: string }>(
      `SELECT DISTINCT worker_id FROM prescreening_event_receipt
        WHERE job_posting_id = $1 AND event_type = 'ANALYZED' AND source = 'engine'`,
      [jobPostingId],
    );
    const mine: string[] = [];
    for (const { worker_id } of distinct.rows) {
      if (await resolveCanonicalWorkerId(db, worker_id) === workerId) mine.push(worker_id);
    }
    if (mine.length === 0) return null;
    return (await db.query<{ session_id: string }>(LATEST_ENGINE_RECEIPT, [jobPostingId, mine])).rows[0]?.session_id ?? null;
  }

  async get(req: Request, res: Response): Promise<void> {
    const { vacancyId, workerId } = req.params;
    if (!IdSchema.safeParse(vacancyId).success || !IdSchema.safeParse(workerId).success) {
      res.status(400).json({ success: false, error: 'Invalid id' });
      return;
    }
    let sessionId: string | null;
    try {
      sessionId = await this.sessionOf(vacancyId, workerId);
    } catch (err) {
      reportError(err instanceof Error ? err : new Error(String(err)), { source: 'PrescreeningGradesController:sessionOf', jobPostingId: vacancyId, workerId });
      res.status(500).json({ success: false, error: 'Internal error' });
      return;
    }
    if (!sessionId) {
      res.status(200).json({ source: 'NONE' });
      return;
    }
    try {
      const gateway = (this.gateway ??= new HttpPrescreeningGradesClient());
      res.status(200).json({ source: 'SERVICE', ...(await gateway.gradesOf(sessionId)) });
    } catch (err) {
      reportError(err instanceof Error ? err : new Error(String(err)), { source: 'PrescreeningGradesController:gradesOf', jobPostingId: vacancyId, workerId, sessionId });
      res.status(502).json({ source: 'UNAVAILABLE' });
    }
  }
}
