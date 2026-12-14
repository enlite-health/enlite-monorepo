/**
 * prescreening-questionnaire-publish-load.e2e.test.ts @integration — spec 118 (DF-8, critério 4).
 *
 * A carga do questionário no prescreening-service pela borda: API real (container) + Postgres real + cliente HTTP REAL apontado para um
 * STUB do prescreening-service subido aqui, no processo do jest (porta 9916; o container chega por `host.docker.internal`, ver
 * `PRESCREENING_SERVICE_URL` em docker-compose.test.yml). O publish no Talentum também vai a stub (porta 9914): nada sai para Talentum,
 * prescreening-service nem canal de verdade. Dados inventados.
 *
 * Provas:
 *  (a) POST publish-talentum de vaga com pergunta → o stub recebe o PUT com o questionário DESSA vaga;
 *  (b) POST prescreening-config em vaga publicada → o stub recebe o PUT com as perguntas novas;
 *  (c) stub respondendo 500 → as duas rotas respondem 502 QUESTIONNAIRE_LOAD_FAILED (spec 120: carga não é mais best-effort) e a publicação/gravação já feita fica;
 *  controle: vaga NÃO publicada não gera carga ao salvar as perguntas.
 *
 * Sabotagem: remover `questionnaireLoader.loadIfPublished` do `onPublished` (a) ou do `savePrescreeningConfig` (b) DEVE derrubar este e2e.
 */
import http from 'http';
import { Pool } from 'pg';
import { createApiClient, createPatientFixture, getMockToken, waitForBackend } from './helpers';
import { TalentumV2Stub } from '../../src/modules/integration/infrastructure/__tests__/talentumV2Stub';

const DATABASE_URL = process.env.DATABASE_URL || 'postgresql://enlite_admin:enlite_password@localhost:5432/enlite_e2e';
const TALENTUM_STUB_PORT = Number(process.env.TALENTUM_STUB_PORT ?? 9914);
const PRESCREENING_STUB_PORT = Number(process.env.PRESCREENING_STUB_PORT ?? 9916);
const PUT_PATH = /^\/internal\/v1\/job-postings\/([0-9a-f-]{36})\/questionnaire$/;

interface Put { jobPostingId: string; questions: Array<{ text: string; expectedResponse: string; weight: number }> }

/** Stub mínimo do `PUT /internal/v1/job-postings/:id/questionnaire`: grava o que chegou e responde no formato que o cliente valida. */
class PrescreeningServiceStub {
  puts: Put[] = [];
  status = 200;
  private server?: http.Server;

  serve(port: number): Promise<void> {
    this.server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        const m = PUT_PATH.exec(req.url ?? '');
        if (req.method !== 'PUT' || !m) { res.writeHead(404).end(); return; }
        const body = JSON.parse(Buffer.concat(chunks).toString() || '{}');
        this.puts.push({ jobPostingId: m[1], questions: body.questions });
        if (this.status !== 200) { res.writeHead(this.status).end(); return; }
        const questions = (body.questions as Array<Record<string, unknown>>).map((q) => ({
          position: q.position, text: q.text, expectedResponse: q.expectedResponse, weight: q.weight,
          required: q.required, analyzed: q.analyzed, earlyStoppage: q.earlyStoppage, responseTypes: q.responseTypes,
        }));
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ jobPostingId: m[1], version: 1, publishedAt: new Date().toISOString(), questions }));
      });
    });
    return new Promise((resolve, reject) => {
      this.server!.once('error', reject);
      this.server!.listen(port, '0.0.0.0', () => resolve());
    });
  }

  close(): Promise<void> {
    return new Promise((done) => (this.server ? this.server.close(() => done()) : done()));
  }

  putsFor(id: string): Put[] { return this.puts.filter((p) => p.jobPostingId === id); }
}

describe('prescreening-service: carga do questionário ao publicar e ao mudar as perguntas (spec 118) @integration', () => {
  const api = createApiClient();
  const talentum = new TalentumV2Stub();
  const prescreening = new PrescreeningServiceStub();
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
    await prescreening.serve(PRESCREENING_STUB_PORT);
    await waitForBackend(api);
    adminToken = await getMockToken(api, { uid: 'presc118-admin', email: 'presc118@e2e.local', role: 'admin' });
    pool = new Pool({ connectionString: DATABASE_URL });
    patientId = await createPatientFixture(pool, 'presc118-publish-load');
  });

  afterAll(async () => {
    if (pool) await pool.end();
    await prescreening.close();
    if (closeTalentum) await closeTalentum();
  });

  beforeEach(() => { prescreening.status = 200; });

  it('(a) publicar vaga com pergunta → o stub recebe o questionário dessa vaga; (b) mudar as perguntas da publicada → recebe a carga nova', async () => {
    const id = await newVacancy(78101, 'EN 78101#1', 'PERGUNTA-SENTINELA-PUBLICA');

    const pub = await api.post(`/api/admin/vacancies/${id}/publish-talentum`, {}, auth());
    expect(pub.status).toBe(200);
    expect(await isDraft(id)).toBe(false);
    expect(prescreening.putsFor(id)).toHaveLength(1);
    expect(prescreening.putsFor(id)[0].questions.map((q) => q.text)).toEqual(['PERGUNTA-SENTINELA-PUBLICA']);

    const cfg = await config(id, 'PERGUNTA-SENTINELA-NOVA');
    expect(cfg.status).toBe(200);
    expect(prescreening.putsFor(id)).toHaveLength(2);
    expect(prescreening.putsFor(id)[1].questions.map((q) => q.text)).toEqual(['PERGUNTA-SENTINELA-NOVA']);
  });

  it('(c) stub devolvendo 500 → publish e salvar as perguntas respondem 502 QUESTIONNAIRE_LOAD_FAILED; o que já foi gravado fica (spec 120)', async () => {
    prescreening.status = 500;
    const id = await newVacancy(78102, 'EN 78102#1', 'PERGUNTA-SENTINELA-500');

    const pub = await api.post(`/api/admin/vacancies/${id}/publish-talentum`, {}, { ...auth(), validateStatus: () => true });
    expect(pub.status).toBe(502);
    expect(pub.data.code).toBe('QUESTIONNAIRE_LOAD_FAILED');
    expect(await isDraft(id)).toBe(false); // o publish já tinha commitado: o projeto Talentum fica
    expect(prescreening.putsFor(id)).toHaveLength(1); // a tentativa existiu: o 500 foi mesmo provocado

    const cfg = await api.post(
      `/api/admin/vacancies/${id}/prescreening-config`,
      { questions: [{ question: 'PERGUNTA-SENTINELA-500-NOVA', desiredResponse: 'ESPERADA-NOVA', weight: 7 }], faq: [] },
      { ...auth(), validateStatus: () => true },
    );
    expect(cfg.status).toBe(502);
    expect(cfg.data.code).toBe('QUESTIONNAIRE_LOAD_FAILED');
    expect(prescreening.putsFor(id)).toHaveLength(2);
    expect(await savedQuestions(id)).toEqual(['PERGUNTA-SENTINELA-500-NOVA']); // a gravação commitou
  });

  it('controle: vaga NÃO publicada (rascunho) salva as perguntas e NÃO gera carga', async () => {
    const id = await newVacancy(78103, 'EN 78103#1', 'PERGUNTA-SENTINELA-RASCUNHO');
    expect(await isDraft(id)).toBe(true);
    const cfg = await config(id, 'PERGUNTA-SENTINELA-RASCUNHO-NOVA');
    expect(cfg.status).toBe(200);
    expect(prescreening.putsFor(id)).toHaveLength(0);
  });
});
