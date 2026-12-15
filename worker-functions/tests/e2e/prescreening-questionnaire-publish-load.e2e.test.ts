/**
 * prescreening-questionnaire-publish-load.e2e.test.ts @integration — spec 118 (DF-8, critério 4).
 *
 * A carga do questionário no prescreening-service pela borda: API real (container) + Postgres real + cliente HTTP REAL apontado para um
 * STUB do prescreening-service que sobe com a stack (container `prescreening-stub`, porta 9916 publicada; a API chega por
 * `PRESCREENING_SERVICE_URL` em docker-compose.test.yml e este teste lê as chamadas por `GET /_puts`). O publish no Talentum também vai a stub (porta 9914): nada sai para Talentum,
 * prescreening-service nem canal de verdade. Dados inventados.
 *
 * Provas:
 *  (a) POST publish de vaga com pergunta → o stub recebe o PUT com o questionário DESSA vaga;
 *  (b) POST prescreening-config em vaga publicada → o stub recebe o PUT com as perguntas novas;
 *  (c) stub respondendo 500 → as duas rotas respondem 502 QUESTIONNAIRE_LOAD_FAILED (spec 120: carga não é mais best-effort) e a publicação/gravação já feita fica;
 *  controle: vaga NÃO publicada não gera carga ao salvar as perguntas.
 *
 * Sabotagem: remover `questionnaireLoader.loadIfPublished` do `onPublished` (a) ou do `savePrescreeningConfig` (b) DEVE derrubar este e2e.
 */
import { Pool } from 'pg';
import { createApiClient, createPatientFixture, getMockToken, waitForBackend } from './helpers';
import { TalentumV2Stub } from '../../src/modules/integration/infrastructure/__tests__/talentumV2Stub';

const DATABASE_URL = process.env.DATABASE_URL || 'postgresql://enlite_admin:enlite_password@localhost:5432/enlite_e2e';
const TALENTUM_STUB_PORT = Number(process.env.TALENTUM_STUB_PORT ?? 9914);
const PRESCREENING_STUB_PORT = Number(process.env.PRESCREENING_STUB_PORT ?? 9916);

interface Put { jobPostingId: string; questions: Array<{ text: string; expectedResponse: string; weight: number }> }

/** Cliente do controle do stub do prescreening-service (container `prescreening-stub` da stack, test-fixtures/prescreening-service-stub.mjs). */
class PrescreeningServiceStub {
  constructor(private readonly base: string) {}

  async setStatus(status: number): Promise<void> {
    const res = await fetch(`${this.base}/_status`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ status }) });
    expect(res.status).toBe(200);
  }

  async putsFor(id: string): Promise<Put[]> {
    const res = await fetch(`${this.base}/_puts`);
    return ((await res.json()) as Put[]).filter((p) => p.jobPostingId === id);
  }
}

describe('prescreening-service: carga do questionário ao publicar e ao mudar as perguntas (spec 118) @integration', () => {
  const api = createApiClient();
  const talentum = new TalentumV2Stub();
  const prescreening = new PrescreeningServiceStub(`http://localhost:${PRESCREENING_STUB_PORT}`);
  let closeTalentum: () => Promise<void>;
  let adminToken: string;
  let pool: Pool;
  let patientId: string;
  const auth = () => ({ headers: { Authorization: `Bearer ${adminToken}` } });

  async function newVacancy(caseNumber: number, title: string, question: string): Promise<string> {
    const res = await api.post(
      '/api/admin/vacancies',
      {
        patient_id: patientId, case_number: caseNumber, title,
        worker_profile_sought: 'AT con experiencia en TEA', schedule_days_hours: 'Lunes a Viernes 09-17hs', providers_needed: 1,
      },
      auth(),
    );
    const id = res.data.data?.id as string;
    expect(id).toBeTruthy();
    await pool.query(
      `INSERT INTO job_posting_prescreening_questions (job_posting_id, question_order, question, desired_response, weight) VALUES ($1, 1, $2, 'ESPERADA-SENTINELA', 5)`,
      [id, question],
    );
    // descrição pronta evita a geração por IA no publish
    await pool.query(`UPDATE job_postings SET talentum_description = 'Descripción inicial' WHERE id = $1`, [id]);
    return id;
  }

  const isDraft = async (id: string) => (await pool.query(`SELECT is_draft FROM job_postings WHERE id = $1`, [id])).rows[0].is_draft as boolean;
  const savedQuestions = async (id: string) =>
    (await pool.query(`SELECT question FROM job_posting_prescreening_questions WHERE job_posting_id = $1 ORDER BY question_order`, [id])).rows.map((r) => r.question as string);
  const config = (id: string, question: string) =>
    api.post(`/api/admin/vacancies/${id}/prescreening-config`, { questions: [{ question, desiredResponse: 'ESPERADA-NOVA', weight: 7 }], faq: [] }, auth());

  beforeAll(async () => {
    closeTalentum = (await talentum.serve(TALENTUM_STUB_PORT)).close;
    await waitForBackend(api);
    adminToken = await getMockToken(api, { uid: 'presc118-admin', email: 'presc118@e2e.local', role: 'admin' });
    pool = new Pool({ connectionString: DATABASE_URL });
    patientId = await createPatientFixture(pool, 'presc118-publish-load');
  });

  afterAll(async () => {
    await prescreening.setStatus(200); // o stub é da stack inteira: não deixa 500 para as outras suítes
    if (pool) await pool.end();
    if (closeTalentum) await closeTalentum();
  });

  beforeEach(async () => { await prescreening.setStatus(200); });

  it('(a) publicar vaga com pergunta → o stub recebe o questionário dessa vaga; (b) mudar as perguntas da publicada → recebe a carga nova', async () => {
    const id = await newVacancy(78101, 'EN 78101#1', 'PERGUNTA-SENTINELA-PUBLICA');

    const pub = await api.post(`/api/admin/vacancies/${id}/publish`, {}, auth());
    expect(pub.status).toBe(200);
    expect(await isDraft(id)).toBe(false);
    expect(await prescreening.putsFor(id)).toHaveLength(1);
    const recibo = await pool.query(`SELECT 1 FROM prescreening_questionnaire_load WHERE job_posting_id = $1`, [id]);
    expect(recibo.rows).toHaveLength(1); // recibo gravado pela carga
    expect((await prescreening.putsFor(id))[0].questions.map((q) => q.text)).toEqual(['PERGUNTA-SENTINELA-PUBLICA']);

    const cfg = await config(id, 'PERGUNTA-SENTINELA-NOVA');
    expect(cfg.status).toBe(200);
    expect(await prescreening.putsFor(id)).toHaveLength(2);
    expect((await prescreening.putsFor(id))[1].questions.map((q) => q.text)).toEqual(['PERGUNTA-SENTINELA-NOVA']);
  });

  it('(c) stub devolvendo 500 → publish e salvar as perguntas respondem 502 QUESTIONNAIRE_LOAD_FAILED; o que já foi gravado fica (spec 120)', async () => {
    await prescreening.setStatus(500);
    const id = await newVacancy(78102, 'EN 78102#1', 'PERGUNTA-SENTINELA-500');

    const pub = await api.post(`/api/admin/vacancies/${id}/publish`, {}, { ...auth(), validateStatus: () => true });
    expect(pub.status).toBe(502);
    expect(pub.data.code).toBe('QUESTIONNAIRE_LOAD_FAILED');
    expect(await isDraft(id)).toBe(false); // o publish já tinha commitado: a vaga fica publicada
    expect(await prescreening.putsFor(id)).toHaveLength(1); // a tentativa existiu: o 500 foi mesmo provocado

    const cfg = await api.post(
      `/api/admin/vacancies/${id}/prescreening-config`,
      { questions: [{ question: 'PERGUNTA-SENTINELA-500-NOVA', desiredResponse: 'ESPERADA-NOVA', weight: 7 }], faq: [] },
      { ...auth(), validateStatus: () => true },
    );
    expect(cfg.status).toBe(502);
    expect(cfg.data.code).toBe('QUESTIONNAIRE_LOAD_FAILED');
    expect(await prescreening.putsFor(id)).toHaveLength(2);
    expect(await savedQuestions(id)).toEqual(['PERGUNTA-SENTINELA-500-NOVA']); // a gravação commitou
  });

  it('controle: vaga NÃO publicada (rascunho) salva as perguntas e NÃO gera carga', async () => {
    const id = await newVacancy(78103, 'EN 78103#1', 'PERGUNTA-SENTINELA-RASCUNHO');
    expect(await isDraft(id)).toBe(true);
    const cfg = await config(id, 'PERGUNTA-SENTINELA-RASCUNHO-NOVA');
    expect(cfg.status).toBe(200);
    expect(await prescreening.putsFor(id)).toHaveLength(0);
  });
});
