/**
 * Caracterização L3b (scheduler-service) — grupo VAGAS, MATCH, CORREDOR E BLOQUEADOS (4 rotas; T280 nº 96, 313, 317 e 349; card #72, T283).
 *
 *   96  POST /api/admin/map/corridor                                          (corredor de transporte público prestador×paciente)
 *   313 POST /api/admin/vacancies/:id/generate-ai-content                      (descrição + pré-triagem pelo modelo)
 *   317 POST /api/admin/vacancies/:id/match                                    (ranking de candidatos da vaga)
 *   349 POST /api/admin/vacancies/blocked-applications/:blockedId/reject       ("Rechazar" um card BLOQUEADO)
 *
 * Congela o que as rotas FAZEM HOJE no monólito, para o scheduler-service passar no mesmo teste: status, forma do corpo, efeito no banco.
 * HTTP real contra a API da stack de teste, Postgres real, nenhum mock de dado. Massa sintética (prefixo `crl3b-vg`), sem texto clínico.
 *
 * Efeitos para fora e como cada um fica sem canal real:
 *   - 96  Google Directions/Routes ([DIRECTIONS], classe F, SEM porta): a stack de teste não tem `GOOGLE_DIRECTIONS_API_KEY`, então o
 *         cliente se recusa a chamar (`directions.skipped`/`no_api_key`, lido no log do contêiner) e `routes.googleapis.com` resolve para
 *         127.0.0.1 no `extra_hosts`. Só o ramo "sem chave" (`sem_ruta`) é alcançável; o `ok` com rotas NÃO está caracterizado aqui
 *         (precisa da porta da T287).
 *   - 313 Vertex AI ([VERTEX], classe F, SEM porta, MITIGADA no CI): o preload `vertexInterceptPreload.js` do contêiner responde com texto
 *         sintético (`stub e2e`) e loga `[VERTEX-STUB] intercepted call` + `NO REAL NETWORK CALL LEFT THIS PROCESS`; o teste lê esse log.
 *   - 317 Cloud KMS ([KMS], transversal): passthrough em NODE_ENV=test.
 *   - 349 nenhum.
 *
 * LISTA (comportamento gravado como está, sem conserto):
 *   - 317 `POST /match` NÃO é só consulta: grava uma candidatura `INVITED`/`source='system'` em `worker_job_applications` para cada candidato
 *         do ranking (a 2ª chamada devolve o mesmo candidato com `alreadyApplied: true`). O corpo nunca avisa isso.
 *   - 317 o ranking devolve `workerName` e `workerPhone` EM CLARO (decifrados) na resposta do POST.
 *   - 317 `distanceKm` vem `null` mesmo com coordenadas na área do prestador e no endereço do paciente; `structuredScore`/`finalScore` = 0.
 *   - 313 não grava nada (descrição e perguntas só voltam no corpo; quem persiste é outra rota) — apesar de ser POST.
 *   - 349 rejeitar duas vezes responde 200 as duas e a 2ª SOBRESCREVE o motivo da 1ª.
 *   - 96  `country` do corpo decide a posse: um par do outro país vira `sem_cobertura` (200), nunca 403/404.
 */
import { Pool } from 'pg';
import { staffAuth } from './helpers/staffAuth';
import { clienteApi, novoPool, UUID_INEXISTENTE, UUID_RE } from './helpers/caracterizacaoL1';
import { apiContainerLogs } from './helpers/apiContainer';
import { completeWorkerProfile, cleanWorkerProfile } from './helpers/aptoWorkerFixture';

const TAG = `crl3b-vg-${Date.now()}`;
const tokenWorker = 'mock_' + Buffer.from(JSON.stringify({ uid: 'crl3b-vg-worker', email: 'crl3b-vg-worker@e2e.local', role: 'worker' })).toString('base64');
const CASO_BASE = 880000 + Math.floor(Math.random() * 9000);

describe('L3b · scheduler · vagas, match, corredor e bloqueados — 4 rotas (caracterização pela borda)', () => {
  const api = clienteApi();
  let pool: Pool;
  let admin: Awaited<ReturnType<typeof staffAuth>>;
  let recruiter: Awaited<ReturnType<typeof staffAuth>>;
  const patientIds: string[] = [];
  const vacancyIds: string[] = [];
  const workerIds: string[] = [];
  let seq = 0;

  const post = async (caminho: string, corpo: unknown, headers?: Record<string, string>) => {
    const res = await api.post(caminho, corpo, headers ? { headers } : undefined);
    return { status: res.status, body: res.data as any };
  };

  async function novoPaciente(): Promise<string> {
    seq += 1;
    const { rows } = await pool.query<{ id: string }>(
      `INSERT INTO patients (clickup_task_id, first_name, last_name, country, is_test) VALUES ($1, 'Crl3bVagas', 'Sintetico', 'AR', true) RETURNING id`,
      [`${TAG}-p${seq}`],
    );
    patientIds.push(rows[0].id);
    return rows[0].id;
  }
  async function novaVaga(patientId: string, status = 'SEARCHING'): Promise<string> {
    seq += 1;
    const { rows } = await pool.query<{ id: string }>(
      `INSERT INTO job_postings (title, patient_id, status, is_draft, country, is_test, case_number)
       VALUES ($1, $2, $3, false, 'AR', true, $4) RETURNING id`,
      [`CRL3B vagas ${TAG}`, patientId, status, CASO_BASE + seq],
    );
    vacancyIds.push(rows[0].id);
    return rows[0].id;
  }
  async function novoPrestador(): Promise<string> {
    seq += 1;
    const { rows } = await pool.query<{ id: string }>(
      `INSERT INTO workers (auth_uid, email, country, timezone, status, is_test)
       VALUES ($1, $2, 'AR', 'America/Argentina/Buenos_Aires', 'REGISTERED', true) RETURNING id`,
      [`${TAG}-w${seq}`, `${TAG}-w${seq}@e2e.test`],
    );
    workerIds.push(rows[0].id);
    return rows[0].id;
  }
  const candidaturas = async (vagaId: string) =>
    (await pool.query(`SELECT worker_id, application_funnel_stage, source FROM worker_job_applications WHERE job_posting_id = $1`, [vagaId])).rows;

  beforeAll(async () => {
    pool = novoPool();
    admin = await staffAuth('crl3b-vg-admin', 'admin', 'AR');
    recruiter = await staffAuth('crl3b-vg-recruiter', 'recruiter', 'AR');
  });

  afterAll(async () => {
    await pool.query(`DELETE FROM worker_blocked_applications WHERE job_posting_id = ANY($1::uuid[])`, [vacancyIds]);
    await pool.query(`DELETE FROM worker_job_applications WHERE job_posting_id = ANY($1::uuid[])`, [vacancyIds]);
    await cleanWorkerProfile(pool, workerIds);
    await pool.query(`DELETE FROM worker_service_areas WHERE worker_id = ANY($1::uuid[])`, [workerIds]);
    await pool.query(`DELETE FROM job_postings WHERE id = ANY($1::uuid[])`, [vacancyIds]);
    await pool.query(`DELETE FROM patient_addresses WHERE patient_id = ANY($1::uuid[])`, [patientIds]);
    await pool.query(`DELETE FROM workers WHERE id = ANY($1::uuid[])`, [workerIds]);
    await pool.query(`DELETE FROM patients WHERE id = ANY($1::uuid[])`, [patientIds]);
    await pool.end();
  });

  // ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
  describe('#317 POST /api/admin/vacancies/:id/match', () => {
    it('404 `Job posting not found` para vaga inexistente', async () => {
      const res = await post(`/api/admin/vacancies/${UUID_INEXISTENTE}/match`, {}, admin.headers);
      expect([res.status, res.body]).toEqual([404, { success: false, error: 'Job posting not found' }]);
    });

    it('200 sem candidatos: corpo completo com o raio default 30 e o raio pedido por `radius_km`; nada gravado', async () => {
      const vaga = await novaVaga(await novoPaciente());
      const padrao = await post(`/api/admin/vacancies/${vaga}/match`, {}, admin.headers);
      expect([padrao.status, padrao.body]).toEqual([
        200,
        { success: true, data: { jobPostingId: vaga, radiusKm: 30, matchSummary: { hardFilteredCount: 0, llmScoredCount: 0 }, candidates: [] } },
      ]);
      const raio = await post(`/api/admin/vacancies/${vaga}/match?top_n=3&radius_km=5&exclude_active=true`, {}, admin.headers);
      expect(raio.status).toBe(200);
      expect(raio.body.data).toMatchObject({ jobPostingId: vaga, radiusKm: 5, candidates: [] });
      expect(await candidaturas(vaga)).toEqual([]);
    });

    it('200 com 1 candidato: forma completa do candidato; e o POST GRAVA a candidatura INVITED/system (LISTA) — a 2ª chamada já vem `alreadyApplied`', async () => {
      const paciente = await novoPaciente();
      await pool.query(
        `INSERT INTO patient_addresses (patient_id, address_formatted, address_raw, source, lat, lng) VALUES ($1, 'x', 'x', 'e2e-test', -34.60, -58.38)`,
        [paciente],
      );
      const vaga = await novaVaga(paciente);
      const w = await novoPrestador();
      await completeWorkerProfile(pool, w, 'validated');
      await pool.query(`UPDATE worker_service_areas SET latitude = -34.61, longitude = -58.40 WHERE worker_id = $1`, [w]);

      const primeira = await post(`/api/admin/vacancies/${vaga}/match`, {}, admin.headers);
      expect(primeira.status).toBe(200);
      expect(primeira.body.data).toMatchObject({ jobPostingId: vaga, radiusKm: 30, matchSummary: { hardFilteredCount: 1, llmScoredCount: 0 } });
      expect(primeira.body.data.candidates).toHaveLength(1);
      expect(primeira.body.data.candidates[0]).toEqual({
        workerId: w,
        workerName: 'Ficticia Teste', // LISTA: nome decifrado em claro no corpo do POST (massa sintética do helper)
        workerPhone: expect.stringMatching(/^\+5411[0-9a-f]{10}$/), // LISTA: telefone em claro
        occupation: null,
        workZone: 'Av. Test 1',
        distanceKm: null, // LISTA: null apesar das coordenadas
        activeCasesCount: 0,
        workerStatus: 'REGISTERED',
        registrationWarning: null,
        structuredScore: 0,
        llmScore: null,
        finalScore: 0,
        llmReasoning: null,
        llmRedFlags: [],
        llmStrengths: [],
        alreadyApplied: false,
      });
      // LISTA: o efeito no banco — o "ranking" convidou o candidato.
      expect(await candidaturas(vaga)).toEqual([{ worker_id: w, application_funnel_stage: 'INVITED', source: 'system' }]);

      // O convite gravado NÃO enfileira mensagem: nenhum canal é acionado pelo match (outbox e eventos vazios).
      const filas = await pool.query(`SELECT (SELECT count(*)::int FROM messaging_outbox) AS outbox, (SELECT count(*)::int FROM domain_events) AS eventos`);
      expect(filas.rows[0]).toEqual({ outbox: 0, eventos: 0 });

      const segunda = await post(`/api/admin/vacancies/${vaga}/match`, {}, admin.headers);
      expect(segunda.body.data.candidates[0]).toMatchObject({ workerId: w, alreadyApplied: true });
      expect(await candidaturas(vaga)).toHaveLength(1);
    });

    it('401 sem token; 403 `Staff access required` para role worker — nada gravado', async () => {
      const vaga = await novaVaga(await novoPaciente());
      const semToken = await post(`/api/admin/vacancies/${vaga}/match`, {});
      expect([semToken.status, semToken.body]).toEqual([401, { success: false, error: 'Authorization header required' }]);
      const worker = await post(`/api/admin/vacancies/${vaga}/match`, {}, { Authorization: `Bearer ${tokenWorker}` });
      expect([worker.status, worker.body]).toEqual([403, { success: false, error: 'Staff access required' }]);
      expect(await candidaturas(vaga)).toEqual([]);
    });

    it('recrutador (staff) também executa o match na stack de teste (engine de permissão desligado)', async () => {
      const vaga = await novaVaga(await novoPaciente());
      const res = await post(`/api/admin/vacancies/${vaga}/match`, {}, recruiter.headers);
      expect(res.status).toBe(200);
      expect(res.body.data).toMatchObject({ jobPostingId: vaga, radiusKm: 30 }); // o candidato do caso anterior segue elegível: não se afirma lista vazia
    });
  });

  // ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
  describe('#313 POST /api/admin/vacancies/:id/generate-ai-content', () => {
    it('404 `Vacancy not found` para vaga inexistente; 401 sem token', async () => {
      const res = await post(`/api/admin/vacancies/${UUID_INEXISTENTE}/generate-ai-content`, {}, admin.headers);
      expect([res.status, res.body]).toEqual([404, { success: false, error: 'Vacancy not found' }]);
      const semToken = await post(`/api/admin/vacancies/${UUID_INEXISTENTE}/generate-ai-content`, {});
      expect([semToken.status, semToken.body]).toEqual([401, { success: false, error: 'Authorization header required' }]);
    });

    it('200 com o Vertex INTERCEPTADO: forma {description, prescreening:{questions, faq}} e NADA gravado (LISTA); o log prova 0 chamada real', async () => {
      const vaga = await novaVaga(await novoPaciente());
      const antes = apiContainerLogs().length;
      const res = await post(`/api/admin/vacancies/${vaga}/generate-ai-content`, {}, admin.headers);
      const log = apiContainerLogs().slice(antes);

      expect(res.status).toBe(200);
      expect(Object.keys(res.body).sort()).toEqual(['data', 'success']);
      expect(res.body.success).toBe(true);
      expect(Object.keys(res.body.data).sort()).toEqual(['description', 'prescreening']);
      expect(Object.keys(res.body.data.prescreening).sort()).toEqual(['faq', 'questions']);
      expect(typeof res.body.data.description).toBe('string');
      expect(res.body.data.description).toContain('stub e2e T019/T019a, sem chamada real');
      expect(res.body.data.prescreening.questions).toEqual([
        {
          question: 'Pergunta sintética (stub e2e T071)?',
          responseType: ['text', 'audio'],
          desiredResponse: 'resposta',
          weight: 5,
          required: true,
          analyzed: true,
          earlyStoppage: false,
        },
      ]);
      expect(res.body.data.prescreening.faq).toEqual([{ question: 'FAQ sintética (stub e2e T071)?', answer: 'Resposta sintética.' }]);

      // Prova de 0 chamada real: o modelo respondeu pelo preload, e nada foi bloqueado como inesperado.
      expect(log).toContain('[VERTEX-STUB] intercepted call');
      expect(log).toContain('NO REAL NETWORK CALL LEFT THIS PROCESS');
      expect(log).not.toContain('[VERTEX-STUB] BLOCKED');

      // LISTA: efeito no banco = nenhum (a rota só devolve; quem grava descrição/perguntas é a de publicação).
      const efeito = await pool.query(
        `SELECT (SELECT count(*)::int FROM job_posting_prescreening_questions WHERE job_posting_id = $1) AS q,
                (SELECT count(*)::int FROM job_posting_prescreening_faq WHERE job_posting_id = $1) AS f,
                (SELECT description IS NULL FROM job_postings WHERE id = $1) AS sem_descricao`,
        [vaga],
      );
      expect(efeito.rows[0]).toEqual({ q: 0, f: 0, sem_descricao: true });
    });

    it('403 para role worker', async () => {
      const res = await post(`/api/admin/vacancies/${UUID_INEXISTENTE}/generate-ai-content`, {}, { Authorization: `Bearer ${tokenWorker}` });
      expect([res.status, res.body]).toEqual([403, { success: false, error: 'Staff access required' }]);
    });
  });

  // ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
  describe('#349 POST /api/admin/vacancies/blocked-applications/:blockedId/reject', () => {
    const CATEGORIAS = 'DISTANCE, SCHEDULE_INCOMPATIBLE, INSUFFICIENT_EXPERIENCE, SALARY_EXPECTATION, WORKER_DECLINED, OVERQUALIFIED, DEPENDENCY_MISMATCH, TALENTUM_NOT_QUALIFIED, OTHER';
    const rota = (id: string) => `/api/admin/vacancies/blocked-applications/${id}/reject`;

    async function novoBloqueado(status = 'SEARCHING'): Promise<{ id: string; vaga: string; worker: string }> {
      const vaga = await novaVaga(await novoPaciente(), status);
      const worker = await novoPrestador();
      const { rows } = await pool.query<{ id: string }>(
        `INSERT INTO worker_blocked_applications (worker_id, job_posting_id, blocked_reason, missing_fields)
         VALUES ($1, $2, 'registration_incomplete', '["doc_identity"]'::jsonb) RETURNING id`,
        [worker, vaga],
      );
      return { id: rows[0].id, vaga, worker };
    }
    const linha = async (id: string) =>
      (await pool.query(`SELECT dismissed_reason, dismissed_at IS NOT NULL AS dispensado FROM worker_blocked_applications WHERE id = $1`, [id])).rows[0];

    it('400 `blockedId must be a valid UUID` — antes de olhar o corpo', async () => {
      const res = await post(rota('nao-e-uuid'), {}, admin.headers);
      expect([res.status, res.body]).toEqual([400, { success: false, error: 'blockedId must be a valid UUID' }]);
    });

    it('400 com a lista de categorias quando `rejectionReasonCategory` falta ou é inválida — nada gravado', async () => {
      const b = await novoBloqueado();
      for (const corpo of [{}, { rejectionReasonCategory: 'NOPE' }, { rejectionReasonCategory: 'distance' }]) {
        const res = await post(rota(b.id), corpo, admin.headers);
        expect([res.status, res.body]).toEqual([400, { success: false, error: `rejectionReasonCategory must be one of: ${CATEGORIAS}` }]);
      }
      expect(await linha(b.id)).toEqual({ dismissed_reason: null, dispensado: false });
    });

    it('404 `Blocked application not found` para id inexistente', async () => {
      const res = await post(rota(UUID_INEXISTENTE), { rejectionReasonCategory: 'OTHER' }, admin.headers);
      expect([res.status, res.body]).toEqual([404, { success: false, error: 'Blocked application not found' }]);
    });

    it('200 grava dismissed_at + dismissed_reason e NÃO cria candidatura; rejeitar de novo é 200 e SOBRESCREVE o motivo (LISTA)', async () => {
      const b = await novoBloqueado();
      const res = await post(rota(b.id), { rejectionReasonCategory: 'DISTANCE' }, admin.headers);
      expect([res.status, res.body]).toEqual([200, { success: true, data: { blockedId: b.id, dismissedReason: 'DISTANCE' } }]);
      expect(b.id).toMatch(UUID_RE);
      expect(await linha(b.id)).toEqual({ dismissed_reason: 'DISTANCE', dispensado: true });
      expect(await candidaturas(b.vaga)).toEqual([]);

      const de_novo = await post(rota(b.id), { rejectionReasonCategory: 'OTHER' }, admin.headers);
      expect([de_novo.status, de_novo.body]).toEqual([200, { success: true, data: { blockedId: b.id, dismissedReason: 'OTHER' } }]);
      expect(await linha(b.id)).toEqual({ dismissed_reason: 'OTHER', dispensado: true });
    });

    it('409 VACANCY_DE_BAJA_READ_ONLY quando a vaga do card foi dada de baja — nada gravado', async () => {
      const b = await novoBloqueado('DE_BAJA');
      const res = await post(rota(b.id), { rejectionReasonCategory: 'DISTANCE' }, admin.headers);
      expect([res.status, res.body]).toEqual([
        409,
        {
          success: false,
          code: 'VACANCY_DE_BAJA_READ_ONLY',
          error: 'Vaga dada de baixa: só consulta.',
          messages: { es: 'Vacante dada de baja: solo consulta.', 'pt-BR': 'Vaga dada de baixa: só consulta.' },
        },
      ]);
      expect(await linha(b.id)).toEqual({ dismissed_reason: null, dispensado: false });
    });

    it('401 sem token; 403 para role worker — nenhum dos dois grava', async () => {
      const b = await novoBloqueado();
      const semToken = await post(rota(b.id), { rejectionReasonCategory: 'OTHER' });
      expect([semToken.status, semToken.body]).toEqual([401, { success: false, error: 'Authorization header required' }]);
      const worker = await post(rota(b.id), { rejectionReasonCategory: 'OTHER' }, { Authorization: `Bearer ${tokenWorker}` });
      expect([worker.status, worker.body]).toEqual([403, { success: false, error: 'Staff access required' }]);
      expect(await linha(b.id)).toEqual({ dismissed_reason: null, dispensado: false });
    });
  });

  // ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
  describe('#96 POST /api/admin/map/corridor', () => {
    const rota = '/api/admin/map/corridor';

    async function par(opts: { lat?: number | null; arquivado?: boolean } = {}): Promise<{ w: string; addr: string }> {
      const paciente = await novoPaciente();
      const w = await novoPrestador();
      const { rows } = await pool.query<{ id: string }>(
        `INSERT INTO patient_addresses (patient_id, address_formatted, address_raw, source, lat, lng, archived_at)
         VALUES ($1, 'x', 'x', 'e2e-test', $2, -58.38, $3) RETURNING id`,
        [paciente, opts.lat === undefined ? -34.6 : opts.lat, opts.arquivado ? new Date() : null],
      );
      await pool.query(`INSERT INTO worker_service_areas (worker_id, address_line, radius_km, latitude, longitude) VALUES ($1, 'Av. Test 1', 5, -34.62, -58.42)`, [w]);
      return { w, addr: rows[0].id };
    }

    it('400 `Invalid corridor request` com os detalhes do zod: campos faltando, chave extra (strict) e país fora de AR|BR', async () => {
      const faltando = await post(rota, { country: 'AR' }, admin.headers);
      expect([faltando.status, faltando.body]).toEqual([
        400,
        {
          success: false,
          error: 'Invalid corridor request',
          details: { formErrors: [], fieldErrors: { workerId: ['Required'], patientAddressId: ['Required'] } },
        },
      ]);
      const extra = await post(rota, { country: 'AR', workerId: UUID_INEXISTENTE, patientAddressId: UUID_INEXISTENTE, extra: 1 }, admin.headers);
      expect([extra.status, extra.body]).toEqual([
        400,
        { success: false, error: 'Invalid corridor request', details: { formErrors: ["Unrecognized key(s) in object: 'extra'"], fieldErrors: {} } },
      ]);
      const pais = await post(rota, { country: 'CL', workerId: UUID_INEXISTENTE, patientAddressId: UUID_INEXISTENTE }, admin.headers);
      expect(pais.status).toBe(400);
      expect(Object.keys(pais.body.details.fieldErrors)).toEqual(['country']);
      const naoUuid = await post(rota, { country: 'AR', workerId: 'x', patientAddressId: 'y' }, admin.headers);
      expect(naoUuid.status).toBe(400);
      expect(Object.keys(naoUuid.body.details.fieldErrors).sort()).toEqual(['patientAddressId', 'workerId']);
    });

    it('200 `sem_cobertura` (straightLineMeters null) para ids inexistentes, endereço arquivado, endereço sem lat e par de OUTRO país (LISTA: nunca 404/403)', async () => {
      const esperado = { success: true, data: { outcome: 'sem_cobertura', straightLineMeters: null, routes: [] } };
      const inexistente = await post(rota, { country: 'AR', workerId: UUID_INEXISTENTE, patientAddressId: UUID_INEXISTENTE }, admin.headers);
      expect([inexistente.status, inexistente.body]).toEqual([200, esperado]);

      const arquivado = await par({ arquivado: true });
      expect((await post(rota, { country: 'AR', workerId: arquivado.w, patientAddressId: arquivado.addr }, admin.headers)).body).toEqual(esperado);
      const semLat = await par({ lat: null });
      expect((await post(rota, { country: 'AR', workerId: semLat.w, patientAddressId: semLat.addr }, admin.headers)).body).toEqual(esperado);
      const outroPais = await par();
      const br = await post(rota, { country: 'BR', workerId: outroPais.w, patientAddressId: outroPais.addr }, admin.headers);
      expect([br.status, br.body]).toEqual([200, esperado]);
    });

    it('200 `sem_ruta` com a distância em linha reta quando há par válido e NÃO há chave do Google; o log prova que o Directions foi pulado (0 chamada real)', async () => {
      const { w, addr } = await par();
      const antes = apiContainerLogs().length;
      const res = await post(rota, { country: 'AR', workerId: w, patientAddressId: addr }, admin.headers);
      const log = apiContainerLogs().slice(antes);
      expect([res.status, res.body]).toEqual([200, { success: true, data: { outcome: 'sem_ruta', straightLineMeters: 4287, routes: [] } }]);
      expect(log).toContain('directions.skipped');
      expect(log).toContain('no_api_key');
    });

    it('401 sem token; 403 `Staff access required` para role worker', async () => {
      const corpo = { country: 'AR', workerId: UUID_INEXISTENTE, patientAddressId: UUID_INEXISTENTE };
      const semToken = await post(rota, corpo);
      expect([semToken.status, semToken.body]).toEqual([401, { success: false, error: 'Authorization header required' }]);
      const worker = await post(rota, corpo, { Authorization: `Bearer ${tokenWorker}` });
      expect([worker.status, worker.body]).toEqual([403, { success: false, error: 'Staff access required' }]);
    });
  });
});
