/**
 * Rota interna de carga da cópia das perguntas de UMA vaga no prescreening-service (spec 114, T022).
 * Montada em `/api/internal` com `internalAuthMiddleware` (sem identidade de serviço: 403 antes daqui).
 * `POST /prescreening/job-postings/:jobPostingId/load`: 200 · 400 · 404 · 409 NO_QUESTIONS · 502 COPY_MISMATCH · 503 · 500 corpo fixo.
 * Log só com a causa segura; nunca texto de pergunta.
 */
import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { routeClass } from '@modules/identity/permissions';
import { reportError, toSafeError } from '@shared/logging';
import {
  JobPostingNotFoundError,
  NoQuestionsToLoadError,
  PrescreeningServiceUnavailableError,
  QuestionnaireCopyMismatchError,
} from '../../application/ports/PrescreeningQuestionnairePort';

const idSchema = z.string().uuid();

export interface IQuestionnaireLoader {
  execute(jobPostingId: string): Promise<{ jobPostingId: string; version: number; questionCount: number }>;
}

export function createPrescreeningQuestionnaireInternalRoutes(useCase: IQuestionnaireLoader): Router {
  const router = Router();
  router.post('/prescreening/job-postings/:jobPostingId/load', routeClass('service'), async (req: Request, res: Response) => {
    const id = idSchema.safeParse(req.params.jobPostingId);
    if (!id.success) {
      res.status(400).json({ error: 'Invalid jobPostingId' });
      return;
    }
    try {
      res.status(200).json(await useCase.execute(id.data));
    } catch (err) {
      if (err instanceof JobPostingNotFoundError) res.status(404).json({ error: 'Job posting not found' });
      else if (err instanceof NoQuestionsToLoadError) res.status(409).json({ error: 'No questions', code: 'NO_QUESTIONS' });
      else if (err instanceof QuestionnaireCopyMismatchError) res.status(502).json({ error: 'Copy mismatch', code: 'COPY_MISMATCH', fields: err.fields });
      else if (err instanceof PrescreeningServiceUnavailableError) {
        res.status(503).json({ error: 'Prescreening service unavailable', code: 'PRESCREENING_SERVICE_UNAVAILABLE', reason: err.reason });
      } else {
        reportError(toSafeError(err), { source: 'PrescreeningQuestionnaire:Route', jobPostingId: id.data });
        res.status(500).json({ error: 'Processing failed' });
      }
    }
  });
  return router;
}
