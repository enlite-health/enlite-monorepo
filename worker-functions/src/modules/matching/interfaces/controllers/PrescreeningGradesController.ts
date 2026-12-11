/**
 * PrescreeningGradesController (spec 116, T307, D-23)
 *
 * GET /api/admin/vacancies/:vacancyId/workers/:workerId/prescreening-grades → perm.require('funnel','read')
 * (a MESMA célula da lista do Kanban). Só traduz HTTP ↔ GetPrescreeningGradesForApplicationUseCase.
 *   200 { source:'SERVICE', ...corpo }  · 200 { source:'NONE' } (sem recibo do motor)  · 502 { source:'UNAVAILABLE' }
 */
import { Request, Response } from 'express';
import { z } from 'zod';
import { reportError } from '@shared/logging';
import type { PrescreeningGradesResult } from '../../application/ports/PrescreeningGradesPorts';
import type { GetPrescreeningGradesForApplicationUseCase } from '../../application/prescreening/GetPrescreeningGradesForApplicationUseCase';

const IdSchema = z.string().uuid();

const STATUS: Record<PrescreeningGradesResult['source'], number> = { SERVICE: 200, NONE: 200, UNAVAILABLE: 502 };

export class PrescreeningGradesController {
  constructor(private readonly useCase: GetPrescreeningGradesForApplicationUseCase) {}

  async get(req: Request, res: Response): Promise<void> {
    const { vacancyId, workerId } = req.params;
    if (!IdSchema.safeParse(vacancyId).success || !IdSchema.safeParse(workerId).success) {
      res.status(400).json({ success: false, error: 'Invalid id' });
      return;
    }
    let result: PrescreeningGradesResult;
    try {
      result = await this.useCase.execute(vacancyId, workerId);
    } catch (err) {
      reportError(err instanceof Error ? err : new Error(String(err)), { source: 'PrescreeningGradesController:get', jobPostingId: vacancyId, workerId });
      res.status(500).json({ success: false, error: 'Internal error' });
      return;
    }
    res.status(STATUS[result.source]).json(result.source === 'SERVICE' ? { source: 'SERVICE', ...result.grades } : { source: result.source });
  }
}
