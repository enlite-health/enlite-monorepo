/**
 * Caracterização L3a (scheduler-service) — grupo PROMPTS DE IA (2 rotas; T280 nº 24, 25; card #72, T283).
 *
 *   24 POST /api/admin/ai-prompts/:slug/preview        25 POST /api/admin/ai-prompts/:slug/undo
 *
 * HTTP real contra a API da stack de teste, Postgres real, nenhum mock de dado.
 *
 * Efeito para fora: o `preview` chama o Vertex AI (Gemini) — "sem porta?" = SIM (`generateContentVertex` direto, serviços criados com
 * `new` no handler; T287 cuidará disso). A chamada é gravada COM A INTERCEPTAÇÃO DO CI: o contêiner da API roda com
 * `NODE_OPTIONS=--require=vertexInterceptPreload.js` (docker-compose.test.yml) + `aiplatform.googleapis.com` → 127.0.0.1. O preload devolve
 * uma resposta sintética e loga `[VERTEX-STUB]`; a prova de 0 chamada real é o número de linhas `intercepted call` no log do contêiner
 * crescer 1 a 1 a cada preview que chega ao modelo (e NÃO crescer nos 4xx). O texto "gerado" nos 200 é do stub, não de modelo.
 * `undo` não tem efeito para fora.
 *
 * LISTA (comportamento gravado como está, sem conserto):
 *   - Sem o engine ABAC ligado (stack de teste) a família `admin.integrations` cai em `untilEnforced: 'admin'`: só o papel `admin` passa;
 *     `recruiter` leva 403 pelo MIDDLEWARE (corpo do middleware), não pelo 403 `{ error: 'Forbidden', details: { cell } }` do controller.
 *   - A ordem das checagens do controller é: corpo (400) → célula (403) → slug (404). Um slug inexistente com corpo inválido devolve 400, não 404.
 *   - 500 de preview fora dos casos mapeados devolve `error: 'Failed to preview ai prompt'` (texto genérico; o original só vai ao log).
 */
import { Pool } from 'pg';
import { randomUUID } from 'crypto';
import { staffAuth } from './helpers/staffAuth';
import { apiContainerLogs } from './helpers/apiContainer';
import { clienteApi, novoPool, UUID_INEXISTENTE } from './helpers/caracterizacaoL1';

const SLUG = 'PRESCREENING_CAREGIVER';
const SLUG_AT = 'PRESCREENING_AT';
const SLUG_DESC = 'VACANCY_DESCRIPTION';
const BODY_V1 = 'Conteudo sintetico v1 (crl3a)';
const BODY_V2 = 'Conteudo sintetico v2 (crl3a)';
const TAG = `crl3a-ap-${Date.now()}`;

const vertexInterceptado = (): number => (apiContainerLogs().match(/\[VERTEX-STUB\] intercepted call/g) ?? []).length;

describe('L3a · prompts de IA — preview (24) e undo (25) (caracterização pela borda)', () => {
  const api = clienteApi();
  let pool: Pool;
  let admin: Awaited<ReturnType<typeof staffAuth>>;
  let recruiter: Awaited<ReturnType<typeof staffAuth>>;
  let patientId: string;
  let vacancyId: string;
  let capturedPrompts: unknown[] = [];
  let capturedAudit: unknown[] = [];

  const ler = async (slug: string) =>
    (await pool.query(`SELECT slug, body, version, is_active, updated_by FROM ai_prompts WHERE slug = $1`, [slug])).rows[0] ?? null;
  const contaTrilha = async (slug: string) =>
    (await pool.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM ai_prompt_audit_log WHERE prompt_id IN (SELECT id FROM ai_prompts WHERE slug = $1)`, [slug])).rows[0].n;
  const semear = async (slug: string, body: string) =>
    pool.query(
      `INSERT INTO ai_prompts (slug, body, version, is_active, created_by, updated_by) VALUES ($1, $2, 1, true, 'seed-crl3a', 'seed-crl3a')`,
      [slug, body],
    );
  const limpar = async (slugs: string[]) => {
    await pool.query(`DELETE FROM ai_prompt_audit_log WHERE prompt_id IN (SELECT id FROM ai_prompts WHERE slug = ANY($1))`, [slugs]);
    await pool.query(`DELETE FROM ai_prompts WHERE slug = ANY($1)`, [slugs]);
  };

  beforeAll(async () => {
    pool = novoPool();
    admin = await staffAuth('crl3a-ap-admin', 'admin');
    recruiter = await staffAuth('crl3a-ap-recruiter', 'recruiter');
    const slugs = [SLUG, SLUG_AT, SLUG_DESC];
    capturedPrompts = (await pool.query(`SELECT to_jsonb(p) AS r FROM ai_prompts p WHERE slug = ANY($1)`, [slugs])).rows.map((x) => x.r);
    capturedAudit = (
      await pool.query(`SELECT to_jsonb(a) AS r FROM ai_prompt_audit_log a WHERE prompt_id IN (SELECT id FROM ai_prompts WHERE slug = ANY($1))`, [slugs])
    ).rows.map((x) => x.r);
    await limpar(slugs);

    patientId = randomUUID();
    await pool.query(
      `INSERT INTO patients (id, clickup_task_id, first_name, last_name, country, status, is_test) VALUES ($1, $2, 'Crl3aPaciente', 'Sintetico', 'AR', 'ACTIVE', true)`,
      [patientId, `${TAG}-p`],
    );
    const addr = await pool.query<{ id: string }>(
      `INSERT INTO patient_addresses (patient_id, address_formatted, is_default, source) VALUES ($1, 'Calle Sintetica 100, CABA', true, 'admin_manual') RETURNING id`,
      [patientId],
    );
    const vn = (await pool.query<{ vn: string }>("SELECT nextval('job_postings_vacancy_number_seq') AS vn")).rows[0].vn;
    const caso = 88000 + parseInt(vn, 10);
    vacancyId = (
      await pool.query<{ id: string }>(
        `INSERT INTO job_postings (vacancy_number, case_number, title, status, country, patient_id, patient_address_id)
         VALUES ($1, $2, $3, 'PENDING_ACTIVATION', 'AR', $4, $5) RETURNING id`,
        [vn, caso, `CASO ${caso}-${vn}`, patientId, addr.rows[0].id],
      )
    ).rows[0].id;
  });

  afterAll(async () => {
    await limpar([SLUG, SLUG_AT, SLUG_DESC]);
    for (const r of capturedPrompts) {
      await pool.query(`INSERT INTO ai_prompts SELECT * FROM jsonb_populate_record(NULL::ai_prompts, $1::jsonb)`, [JSON.stringify(r)]);
    }
    for (const r of capturedAudit) {
      await pool.query(`INSERT INTO ai_prompt_audit_log SELECT * FROM jsonb_populate_record(NULL::ai_prompt_audit_log, $1::jsonb)`, [JSON.stringify(r)]);
    }
    await pool.query(`DELETE FROM job_postings WHERE id = $1`, [vacancyId]);
    await pool.query(`DELETE FROM patient_addresses WHERE patient_id = $1`, [patientId]);
    await pool.query(`DELETE FROM patients WHERE id = $1`, [patientId]);
    await pool.end();
  });

  describe('T280 #25 — POST /api/admin/ai-prompts/:slug/undo', () => {
    const url = (slug: string) => `/api/admin/ai-prompts/${slug}/undo`;

    beforeEach(async () => {
      await limpar([SLUG]);
      await semear(SLUG, BODY_V1);
    });

    it('401 sem token; 403 recruiter (middleware); o banco não muda', async () => {
      expect((await api.post(url(SLUG), { version: 1 })).status).toBe(401);
      const rec = await api.post(url(SLUG), { version: 1 }, { headers: recruiter.headers });
      expect(rec.status).toBe(403);
      expect(rec.data.success).toBe(false);
      expect(await ler(SLUG)).toMatchObject({ body: BODY_V1, version: 1 });
    });

    it('400 `Invalid body` para corpo sem version, version não inteira e chave extra (.strict()) — antes do 404 de slug', async () => {
      for (const corpo of [{}, { version: 1.5 }, { version: '1' }, { version: 1, extra: true }]) {
        const res = await api.post(url(SLUG), corpo, { headers: admin.headers });
        expect(res.status).toBe(400);
        expect(res.data).toMatchObject({ success: false, error: 'Invalid body' });
        expect(res.data.details).toBeDefined();
      }
      const slugInexistente = await api.post(url('SLUG_QUE_NAO_EXISTE'), {}, { headers: admin.headers });
      expect(slugInexistente.status).toBe(400);
    });

    it('404 `ai_prompt_nao_encontrado` para slug fora do conjunto fechado e para slug válido sem linha no banco', async () => {
      const fora = await api.post(url('SLUG_QUE_NAO_EXISTE'), { version: 1 }, { headers: admin.headers });
      expect(fora.status).toBe(404);
      expect(fora.data).toEqual({ success: false, error: 'ai_prompt_nao_encontrado' });

      await limpar([SLUG]);
      const semLinha = await api.post(url(SLUG), { version: 1 }, { headers: admin.headers });
      expect(semLinha.status).toBe(404);
      expect(semLinha.data).toEqual({ success: false, error: 'ai_prompt_nao_encontrado' });
    });

    it('422 `sem_versao_anterior` quando a linha nunca foi editada (sem trilha para desfazer); o banco não muda', async () => {
      const res = await api.post(url(SLUG), { version: 1 }, { headers: admin.headers });
      expect(res.status).toBe(422);
      expect(res.data).toEqual({ success: false, error: 'sem_versao_anterior' });
      expect(await ler(SLUG)).toMatchObject({ body: BODY_V1, version: 1 });
    });

    it('409 `version_conflict` com currentVersion e updatedBy quando a version do cliente está velha; o banco não muda', async () => {
      const put = await api.put(`/api/admin/ai-prompts/${SLUG}`, { body: BODY_V2, version: 1 }, { headers: admin.headers });
      expect(put.status).toBe(200);
      expect(put.data.data).toMatchObject({ slug: SLUG, body: BODY_V2, version: 2 });

      const res = await api.post(url(SLUG), { version: 1 }, { headers: admin.headers });
      expect(res.status).toBe(409);
      expect(res.data).toMatchObject({ success: false, error: 'version_conflict', currentVersion: 2 });
      expect(typeof res.data.updatedBy).toBe('string');
      expect(await ler(SLUG)).toMatchObject({ body: BODY_V2, version: 2 });
    });

    it('200 desfaz UM passo: o corpo volta ao v1, a version AVANÇA (3), a trilha ganha uma linha e o corpo é { slug, body, version, updatedBy, updatedAt, isActive }', async () => {
      await api.put(`/api/admin/ai-prompts/${SLUG}`, { body: BODY_V2, version: 1 }, { headers: admin.headers });
      const trilhaAntes = await contaTrilha(SLUG);

      const res = await api.post(url(SLUG), { version: 2 }, { headers: admin.headers });
      expect(res.status).toBe(200);
      expect(res.data.success).toBe(true);
      expect(Object.keys(res.data.data).sort()).toEqual(['body', 'isActive', 'slug', 'updatedAt', 'updatedBy', 'version']);
      expect(res.data.data).toMatchObject({ slug: SLUG, body: BODY_V1, version: 3, isActive: true });
      expect(await ler(SLUG)).toMatchObject({ body: BODY_V1, version: 3 });
      expect(await contaTrilha(SLUG)).toBe(trilhaAntes + 1);
    });

    it('sem efeito para fora: o undo não passa pelo Vertex (contador do stub não muda)', async () => {
      await api.put(`/api/admin/ai-prompts/${SLUG}`, { body: BODY_V2, version: 1 }, { headers: admin.headers });
      const antes = vertexInterceptado();
      await api.post(url(SLUG), { version: 2 }, { headers: admin.headers });
      expect(vertexInterceptado()).toBe(antes);
    });
  });

  describe('T280 #24 — POST /api/admin/ai-prompts/:slug/preview', () => {
    const url = (slug: string) => `/api/admin/ai-prompts/${slug}/preview`;

    beforeEach(async () => {
      await limpar([SLUG, SLUG_AT, SLUG_DESC]);
      await semear(SLUG, BODY_V1);
    });

    it('401 sem token; 403 recruiter (middleware); nenhuma chamada ao modelo', async () => {
      const antes = vertexInterceptado();
      expect((await api.post(url(SLUG), { body: 'x', jobPostingId: vacancyId })).status).toBe(401);
      expect((await api.post(url(SLUG), { body: 'x', jobPostingId: vacancyId }, { headers: recruiter.headers })).status).toBe(403);
      expect(vertexInterceptado()).toBe(antes);
    });

    it('400 `Invalid body` para body vazio/só espaços, jobPostingId que não é UUID, chave extra e corpo vazio; 0 chamada ao modelo', async () => {
      const antes = vertexInterceptado();
      for (const corpo of [
        { body: '', jobPostingId: vacancyId },
        { body: '   ', jobPostingId: vacancyId },
        { body: 'x', jobPostingId: 'nao-e-uuid' },
        { body: 'x', jobPostingId: vacancyId, extra: 1 },
        {},
      ]) {
        const res = await api.post(url(SLUG), corpo, { headers: admin.headers });
        expect(res.status).toBe(400);
        expect(res.data).toMatchObject({ success: false, error: 'Invalid body' });
      }
      expect(vertexInterceptado()).toBe(antes);
    });

    it('404 `ai_prompt_nao_encontrado` para slug fora do conjunto; 404 `caso_nao_encontrado` para vaga inexistente; 0 chamada ao modelo', async () => {
      const antes = vertexInterceptado();
      const slugFora = await api.post(url('SLUG_QUE_NAO_EXISTE'), { body: 'x', jobPostingId: vacancyId }, { headers: admin.headers });
      expect(slugFora.status).toBe(404);
      expect(slugFora.data).toEqual({ success: false, error: 'ai_prompt_nao_encontrado' });

      for (const slug of [SLUG_DESC, SLUG_AT]) {
        const semCaso = await api.post(url(slug), { body: 'x', jobPostingId: UUID_INEXISTENTE }, { headers: admin.headers });
        expect(semCaso.status).toBe(404);
        expect(semCaso.data).toEqual({ success: false, error: 'caso_nao_encontrado' });
      }
      expect(vertexInterceptado()).toBe(antes);
    });

    it('200 PRESCREENING_*: `generated` é o JSON do prescreening devolvido pelo STUB do Vertex; 1 chamada interceptada; nada gravado', async () => {
      const prompts = await ler(SLUG);
      const trilha = await contaTrilha(SLUG);
      const antes = vertexInterceptado();

      const res = await api.post(url(SLUG), { body: 'Instrucao sintetica de preview', jobPostingId: vacancyId }, { headers: admin.headers });
      expect(res.status).toBe(200);
      expect(res.data.success).toBe(true);
      expect(Object.keys(res.data.data).sort()).toEqual(['generated', 'jobPostingId', 'slug']);
      expect(res.data.data).toMatchObject({ jobPostingId: vacancyId, slug: SLUG });
      const gerado = JSON.parse(res.data.data.generated);
      expect(gerado).toHaveProperty('questions');
      expect(gerado).toHaveProperty('faq');

      expect(vertexInterceptado()).toBe(antes + 1);
      expect(await ler(SLUG)).toEqual(prompts);
      expect(await contaTrilha(SLUG)).toBe(trilha);
    });

    it('200 VACANCY_DESCRIPTION: `generated` é texto do STUB (descrição), 1 chamada interceptada', async () => {
      const antes = vertexInterceptado();
      const res = await api.post(url(SLUG_DESC), { body: 'Instrucao sintetica de descricao', jobPostingId: vacancyId }, { headers: admin.headers });
      expect(res.status).toBe(200);
      expect(res.data.data).toMatchObject({ jobPostingId: vacancyId, slug: SLUG_DESC });
      expect(typeof res.data.data.generated).toBe('string');
      expect(res.data.data.generated.length).toBeGreaterThan(0);
      expect(vertexInterceptado()).toBe(antes + 1);
    });

    it('503 `modelo_indisponivel` quando o modelo falha (marcador do preload no texto em edição); não grava nada', async () => {
      const trilha = await contaTrilha(SLUG);
      const res = await api.post(url(SLUG), { body: 'Instrucao [E2E-MODEL-DOWN] sintetica', jobPostingId: vacancyId }, { headers: admin.headers });
      expect(res.status).toBe(503);
      expect(res.data).toEqual({ success: false, error: 'modelo_indisponivel' });
      expect(await contaTrilha(SLUG)).toBe(trilha);
    });
  });
});
