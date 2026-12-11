/**
 * PrescreeningQuestionnaireCopyLowAnchor.repo.test.ts — spec 116, fase 6, T605b (D-22): a cópia enviada ao prescreening-service
 * leva `lowAnchor` (NULL → null) e o payload que vai à Talentum NÃO leva. Postgres REAL; fixtures INVENTADAS.
 * Nada toca a Talentum: o cliente é um fake que só captura o payload do `updatePrescreening`.
 *
 *   docker run -d --name e2e116f6-pg -p 127.0.0.1:5476:5432 -e POSTGRES_USER=enlite_admin -e POSTGRES_PASSWORD=enlite_password -e POSTGRES_DB=enlite_e2e postgis/postgis:16-3.4
 *   DATABASE_URL=postgresql://enlite_admin:enlite_password@127.0.0.1:5476/enlite_e2e node scripts/run-migrations-docker.js
 *   DATABASE_URL=postgresql://enlite_admin:enlite_password@127.0.0.1:5476/enlite_e2e npx jest --config jest.config.repo.js PrescreeningQuestionnaireCopyLowAnchor --maxWorkers=2
 */
import { Pool } from 'pg';

const DATABASE_URL = process.env.DATABASE_URL || 'postgresql://enlite_admin:enlite_password@127.0.0.1:5476/enlite_e2e';

import { PgPrescreeningQuestionnaireSource } from '../../src/modules/matching/infrastructure/PgPrescreeningQuestionnaireSource';
import { SyncVacancyContentToTalentumUseCase } from '../../src/modules/integration/application/SyncVacancyContentToTalentumUseCase';

const ANCHOR = 'Ejemplo inventado que no cumple';

describe('cópia ao serviço × payload da Talentum — lowAnchor (Postgres real)', () => {
  let pool: Pool;
  let jobId: string;

  beforeAll(async () => {
    pool = new Pool({ connectionString: DATABASE_URL });
    jobId = (await pool.query(
      `INSERT INTO job_postings (title, description, status, talentum_project_id) VALUES ('Vaga inventada 116f6b', 'x', 'SEARCHING', 'proj-inventado') RETURNING id`,
    )).rows[0].id;
    await pool.query(
      `INSERT INTO job_posting_prescreening_questions (job_posting_id, question, desired_response, weight, question_order, low_anchor)
       VALUES ($1, 'Pregunta inventada uno', 'Respuesta inventada', 5, 1, $2), ($1, 'Pregunta inventada dos', 'Respuesta inventada', 5, 2, NULL)`,
      [jobId, ANCHOR],
    );
  });
  afterAll(async () => {
    await pool.query('DELETE FROM job_postings WHERE id = $1', [jobId]);
    await pool.end();
  });

  it('a cópia leva lowAnchor (NULL vira null) e o payload da Talentum não leva', async () => {
    const copy = await new PgPrescreeningQuestionnaireSource(pool).questionsOf(jobId);
    expect(copy.map((q) => [q.position, q.lowAnchor])).toEqual([[1, ANCHOR], [2, null]]);

    const sent: unknown[] = [];
    const client = {
      getPrescreening: async () => ({ title: 't', description: 'd', questions: [] }),
      updatePrescreening: async (_id: string, payload: unknown) => { sent.push(payload); },
    };
    const result = await new SyncVacancyContentToTalentumUseCase(pool, async () => client as never).propagate(jobId);
    expect(result.status).toBe('OK');
    expect(sent).toHaveLength(1);
    const wire = JSON.stringify(sent[0]).toLowerCase();
    expect(wire).toContain('pregunta inventada uno'); // o payload existe e leva as perguntas...
    expect(wire).not.toContain('anchor'); // ...sem a chave...
    expect(wire).not.toContain(ANCHOR.toLowerCase()); // ...nem o valor
  });
});
