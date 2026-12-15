import type { Pool } from 'pg';
import { lockQuestionnaireWrite } from '@shared/lockQuestionnaireWrite';
import { txBoundPool } from '@shared/database/txBoundPool';
import type { QuestionnaireLoadTx, QuestionnaireLoadUnitOfWork } from '../application/ports/QuestionnaireLoadUnitOfWork';
import { PgPrescreeningQuestionnaireSource } from './PgPrescreeningQuestionnaireSource';

/** client do Pool → BEGIN → lockQuestionnaireWrite → work (Source em `txBoundPool(client)`) → COMMIT; falha → ROLLBACK. */
export class PgQuestionnaireLoadUnitOfWork implements QuestionnaireLoadUnitOfWork {
  constructor(private readonly pool: Pick<Pool, 'connect'>) {}

  async run<T>(jobPostingId: string, work: (tx: QuestionnaireLoadTx) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await lockQuestionnaireWrite(client, jobPostingId);
      const result = await work({
        source: new PgPrescreeningQuestionnaireSource(txBoundPool(client)),
        markLoaded: async () => {
          await client.query(
            `INSERT INTO prescreening_questionnaire_load (job_posting_id) VALUES ($1)
             ON CONFLICT (job_posting_id) DO UPDATE SET loaded_at = now()`,
            [jobPostingId],
          );
        },
      });
      await client.query('COMMIT');
      return result;
    } catch (err) {
      try {
        await client.query('ROLLBACK');
      } catch {
        /* conexão perdida: o erro original é o que importa */
      }
      throw err;
    } finally {
      client.release();
    }
  }
}
