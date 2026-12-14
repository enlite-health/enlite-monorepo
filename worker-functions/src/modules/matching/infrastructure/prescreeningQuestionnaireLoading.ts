import type { Pool } from 'pg';
import { LoadJobPostingQuestionnaireUseCase } from '../application/prescreening/LoadJobPostingQuestionnaireUseCase';
import { BestEffortQuestionnaireLoader } from '../application/prescreening/BestEffortQuestionnaireLoader';
import { PgPrescreeningQuestionnaireSource } from './PgPrescreeningQuestionnaireSource';
import { HttpPrescreeningQuestionnaireClient, prescreeningServiceOptsFromEnv } from './HttpPrescreeningQuestionnaireClient';

/** Única composição do use case de carga (rota interna do index.ts e a carga pós-publicação/pós-mudança de perguntas). */
export function buildLoadJobPostingQuestionnaireUseCase(db: Pool): LoadJobPostingQuestionnaireUseCase {
  return new LoadJobPostingQuestionnaireUseCase(
    new PgPrescreeningQuestionnaireSource(db),
    new HttpPrescreeningQuestionnaireClient(prescreeningServiceOptsFromEnv()),
  );
}

/** Publicada = lançada (`is_draft = false`, o que o publish grava) e viva. */
export function buildQuestionnaireLoader(db: Pool): BestEffortQuestionnaireLoader {
  return new BestEffortQuestionnaireLoader(buildLoadJobPostingQuestionnaireUseCase(db), async (id) => {
    const r = await db.query(`SELECT 1 FROM job_postings WHERE id = $1 AND is_draft = false AND deleted_at IS NULL`, [id]);
    return (r?.rows?.length ?? 0) > 0;
  });
}
