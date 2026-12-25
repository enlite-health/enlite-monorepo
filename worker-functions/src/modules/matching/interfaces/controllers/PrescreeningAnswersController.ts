/**
 * PrescreeningAnswersController — modal "Ver respuestas" do card
 *
 * GET /api/admin/vacancies/:vacancyId/workers/:workerId/prescreening-answers → perm.require('prescreening_answers','read')
 * (célula própria: ver o card NÃO basta para ler as respostas; cada abertura fica em `resource_access_log`). Só traduz HTTP ↔ GetPrescreeningAnswersForApplicationUseCase.
 *   200 { source:'SERVICE', ...corpo }  · 200 { source:'TALENTUM', ...histórico }  · 200 { source:'NONE' } (sem recibo do serviço)  · 502 { source:'UNAVAILABLE' }
 */
import { Request, Response } from 'express';
import { z } from 'zod';
import { reportError } from '@shared/logging';
import type { PrescreeningAnswersResult } from '../../application/ports/PrescreeningAnswersPorts';
import type { GetPrescreeningAnswersForApplicationUseCase } from '../../application/prescreening/GetPrescreeningAnswersForApplicationUseCase';

const IdSchema = z.string().uuid();

const STATUS: Record<PrescreeningAnswersResult['source'], number> = { SERVICE: 200, TALENTUM: 200, NONE: 200, UNAVAILABLE: 502 };

export class PrescreeningAnswersController {
  constructor(private readonly useCase: GetPrescreeningAnswersForApplicationUseCase) {}

  async get(req: Request, res: Response): Promise<void> {
    const { vacancyId, workerId } = req.params;
    if (!IdSchema.safeParse(vacancyId).success || !IdSchema.safeParse(workerId).success) {
      res.status(400).json({ success: false, error: 'Invalid id' });
      return;
    }
    let result: PrescreeningAnswersResult;
    try {
      result = await this.useCase.execute(vacancyId, workerId);
    } catch (err) {
      reportError(err instanceof Error ? err : new Error(String(err)), { source: 'PrescreeningAnswersController:get', jobPostingId: vacancyId, workerId });
      res.status(500).json({ success: false, error: 'Internal error' });
      return;
    }
    res.status(STATUS[result.source]).json('answers' in result ? { source: result.source, ...result.answers } : { source: result.source });
  }
}
