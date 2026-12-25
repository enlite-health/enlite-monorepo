/**
 * Caracterização L3b (scheduler-service) — grupo PRESTADORES × ENCUADRES (10 rotas; T280 nº 374, 396, 397, 452, 453, 454, 455, 457, 458 e 487; card #72, T283).
 *
 *   374 POST /api/admin/workers/:id/documents/ingest-from-url   (triage-service manda uma URL de mídia para virar documento)
 *   396 GET  /api/cases/:caseNumber/encuadres
 *   397 GET  /api/cases/:caseNumber/workers
 *   452 GET  /api/workers/:id/cases
 *   453 PUT  /api/workers/:id/doc-expiry
 *   454 GET  /api/workers/:id/encuadres
 *   455 PUT  /api/workers/:id/occupation
 *   457 GET  /api/workers/by-status/:status
 *   458 GET  /api/workers/docs-expiring
 *   487 GET  /api/workers/status-dashboard
 *
 * Congela o que as rotas FAZEM HOJE no monólito, para o scheduler-service passar no mesmo teste: status, forma do corpo, efeito no banco.
 * HTTP real contra a API da stack de teste, Postgres real, nenhum mock de dado. Massa sintética (prefixo `crl3b-we`): e-mails `@e2e.test`,
 * nome do paciente "Crl3bEncuadre", nomes crus "Raw Sintetico"; sem texto clínico.
 *
 * Efeitos para fora: só a 374 tem (GCS + download de mídia por URL + KMS). Na stack de teste `ALLOWED_MEDIA_HOSTS` está vazio, então o
 * host é recusado ANTES de qualquer download (422) e nada chega ao GCS: a prova é a ausência de linha em `worker_documents` e o 422 com o
 * host. O download feliz (201) NÃO está caracterizado aqui (precisaria de um host local na allowlist, que é env do contêiner). As outras
 * 9 rotas só tocam o banco (o KMS é passthrough em NODE_ENV=test).
 *
 * LISTA (comportamento gravado como está, sem conserto):
 *   - 457 `by-status/:status` responde 500 `Erro interno` para QUALQUER status válido: a consulta seleciona `first_name`/`last_name`, colunas que
 *         já não existem em `workers` (viraram `*_encrypted`). A rota está quebrada e sem uso; só o 400 de status inválido funciona.
 *   - 454/452 devolvem `caseNumber`, `vacancyNumber` e `patientName` SEMPRE `null`: a consulta junta a vaga, mas o mapeador descarta as colunas.
 *   - 455 `occupation` de prestador INEXISTENTE responde 200 e `{ workerId, occupation }` — o UPDATE não casa linha nenhuma e ninguém avisa.
 *   - 453 `doc-expiry` de prestador inexistente responde 500 (violação de FK vira `Erro interno`); data inválida também.
 *   - 453 só grava a data que vem truthy: mandar `null`/vazio NÃO limpa a validade já gravada (não há como apagar por esta rota).
 *   - 454/452 com id que não é UUID respondem 500 `Erro interno` (o erro do Postgres vira 500, não 400).
 *   - 374 role worker responde 401 sem corpo (as outras 9 rotas respondem 403 `Staff access required`).
 *   - 374 não valida `documentType` antes do host: um tipo inexistente com host bloqueado responde o mesmo 422 de host.
 *   - 487 conta TODOS os prestadores não mesclados do banco, sem filtro de país/realm de teste.
 */
import { Pool } from 'pg';
import { staffAuth } from './helpers/staffAuth';
import { clienteApi, novoPool, UUID_INEXISTENTE } from './helpers/caracterizacaoL1';

const TAG = `crl3b-we-${Date.now()}`;
const tokenWorker = 'mock_' + Buffer.from(JSON.stringify({ uid: 'crl3b-we-worker', email: 'crl3b-we-worker@e2e.local', role: 'worker' })).toString('base64');
const CASO = 870000 + Math.floor(Math.random() * 9000);
const DATA = (iso: string): string => new Date(iso).toISOString();

describe('L3b · scheduler · prestadores × encuadres — 10 rotas (caracterização pela borda)', () => {
  const api = clienteApi();
  let pool: Pool;
  let admin: Awaited<ReturnType<typeof staffAuth>>;
  const patientIds: string[] = [];
  const vacancyIds: string[] = [];
  const workerIds: string[] = [];
  let seq = 0;
  let patientId: string;
  let vagaId: string;
  let vagaBId: string;
  let workerId: string;
  let encuadreAId: string;
  let encuadreBId: string;
  let encuadreRawId: string;
  let encuadreRaw2Id: string;

  const get = async (caminho: string, headers?: Record<string, string>) => {
    const res = await api.get(caminho, headers ? { headers } : undefined);
    return { status: res.status, body: res.data as any };
  };
  const enviar = async (metodo: 'put' | 'post', caminho: string, corpo: unknown, headers?: Record<string, string>) => {
    const res = await api[metodo](caminho, corpo, headers ? { headers } : undefined);
    return { status: res.status, body: res.data as any };
  };
  const comoWorker = { Authorization: `Bearer ${tokenWorker}` };

  async function novoPrestador(status = 'REGISTERED'): Promise<string> {
    seq += 1;
    const { rows } = await pool.query<{ id: string }>(
      `INSERT INTO workers (auth_uid, email, country, timezone, status, is_test)
       VALUES ($1, $2, 'AR', 'America/Argentina/Buenos_Aires', $3, true) RETURNING id`,
      [`${TAG}-w${seq}`, `${TAG}-w${seq}@e2e.test`, status],
    );
    workerIds.push(rows[0].id);
    return rows[0].id;
  }

  beforeAll(async () => {
    pool = novoPool();
    admin = await staffAuth('crl3b-we-admin', 'admin', 'AR');
    patientId = (await pool.query<{ id: string }>(
      `INSERT INTO patients (clickup_task_id, first_name, last_name, country, is_test) VALUES ($1, 'Crl3bEncuadre', 'Sintetico', 'AR', true) RETURNING id`,
      [`${TAG}-p`],
    )).rows[0].id;
    patientIds.push(patientId);
    vagaId = (await pool.query<{ id: string }>(
      `INSERT INTO job_postings (title, patient_id, status, is_draft, country, is_test, case_number) VALUES ($1, $2, 'SEARCHING', false, 'AR', true, $3) RETURNING id`,
      [`CRL3B encuadres ${TAG}`, patientId, CASO],
    )).rows[0].id;
    vacancyIds.push(vagaId);
    workerId = await novoPrestador();
    vagaBId = (await pool.query<{ id: string }>(
      `INSERT INTO job_postings (title, patient_id, status, is_draft, country, is_test, case_number) VALUES ($1, $2, 'SEARCHING', false, 'AR', true, $3) RETURNING id`,
      [`CRL3B encuadres B ${TAG}`, patientId, CASO + 1],
    )).rows[0].id;
    vacancyIds.push(vagaBId);
    // Um prestador com 1 encuadre em cada vaga (A: RECHAZADO em 10/11; B: SELECCIONADO em 20/11; unique worker×vaga) + 2 encuadres só com nome/telefone cru na vaga A.
    encuadreAId = (await pool.query<{ id: string }>(
      `INSERT INTO encuadres (worker_id, job_posting_id, resultado, interview_date) VALUES ($1, $2, 'RECHAZADO', '2026-11-10') RETURNING id`,
      [workerId, vagaId],
    )).rows[0].id;
    encuadreBId = (await pool.query<{ id: string }>(
      `INSERT INTO encuadres (worker_id, job_posting_id, resultado, interview_date) VALUES ($1, $2, 'SELECCIONADO', '2026-11-20') RETURNING id`,
      [workerId, vagaBId],
    )).rows[0].id;
    encuadreRawId = (await pool.query<{ id: string }>(
      `INSERT INTO encuadres (job_posting_id, worker_raw_name, worker_raw_phone, resultado) VALUES ($1, 'Raw Sintetico', '5490000', 'AT_NO_ACEPTA') RETURNING id`,
      [vagaId],
    )).rows[0].id;
    encuadreRaw2Id = (await pool.query<{ id: string }>(
      `INSERT INTO encuadres (job_posting_id, worker_raw_name, worker_raw_phone, resultado) VALUES ($1, 'Raw Sintetico', '5490000', 'PENDIENTE') RETURNING id`,
      [vagaId],
    )).rows[0].id;
  });

  afterAll(async () => {
    await pool.query(`DELETE FROM encuadres WHERE job_posting_id = ANY($1::uuid[])`, [vacancyIds]);
    await pool.query(`DELETE FROM worker_documents WHERE worker_id = ANY($1::uuid[])`, [workerIds]);
    await pool.query(`DELETE FROM job_postings WHERE id = ANY($1::uuid[])`, [vacancyIds]);
    await pool.query(`DELETE FROM workers WHERE id = ANY($1::uuid[])`, [workerIds]);
    await pool.query(`DELETE FROM patients WHERE id = ANY($1::uuid[])`, [patientIds]);
    await pool.end();
  });

  // ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
  describe('#454 GET /api/workers/:id/encuadres', () => {
    it('200 com os encuadres do prestador (mais recente primeiro); caseNumber/vacancyNumber/patientName vêm null (LISTA)', async () => {
      const res = await get(`/api/workers/${workerId}/encuadres`, admin.headers);
      expect(res.status).toBe(200);
      expect(Object.keys(res.body).sort()).toEqual(['data', 'success', 'total']);
      expect(res.body.total).toBe(2);
      const base = { caseNumber: null, vacancyNumber: null, patientName: null, recruitmentDate: null, recruiterName: null, acceptsCase: null, rejectionReason: null, redireccionamiento: null, createdAt: expect.any(String) };
      expect(res.body.data).toEqual([
        { ...base, id: encuadreBId, jobPostingId: vagaBId, resultado: 'SELECCIONADO', interviewDate: DATA('2026-11-20') },
        { ...base, id: encuadreAId, jobPostingId: vagaId, resultado: 'RECHAZADO', interviewDate: DATA('2026-11-10') },
      ]);
    });

    it('200 lista vazia para prestador sem encuadre e para UUID inexistente; 500 `Erro interno` para id que não é UUID (LISTA)', async () => {
      const vazio = await novoPrestador();
      for (const id of [vazio, UUID_INEXISTENTE]) {
        const res = await get(`/api/workers/${id}/encuadres`, admin.headers);
        expect([res.status, res.body]).toEqual([200, { success: true, data: [], total: 0 }]);
      }
      const ruim = await get('/api/workers/nao-e-uuid/encuadres', admin.headers);
      expect([ruim.status, ruim.body]).toEqual([500, { success: false, error: 'Erro interno' }]);
    });

    it('401 sem token; 403 `Staff access required` para role worker', async () => {
      expect(await get(`/api/workers/${workerId}/encuadres`)).toEqual({ status: 401, body: { success: false, error: 'Authorization header required' } });
      expect(await get(`/api/workers/${workerId}/encuadres`, comoWorker)).toEqual({ status: 403, body: { success: false, error: 'Staff access required' } });
    });
  });

  describe('#452 GET /api/workers/:id/cases', () => {
    it('200 agrupa por vaga (1 caso por vaga, mais recente primeiro) com o resumo por classe do último resultado', async () => {
      const res = await get(`/api/workers/${workerId}/cases`, admin.headers);
      expect([res.status, res.body]).toEqual([
        200,
        {
          success: true,
          data: [
            // LISTA: caseNumber/vacancyNumber/patientName null (ver 454)
            { jobPostingId: vagaBId, caseNumber: null, vacancyNumber: null, patientName: null, lastResultado: 'SELECCIONADO', lastInterviewDate: DATA('2026-11-20'), totalEncuadres: 1, status: 'SELECCIONADO' },
            { jobPostingId: vagaId, caseNumber: null, vacancyNumber: null, patientName: null, lastResultado: 'RECHAZADO', lastInterviewDate: DATA('2026-11-10'), totalEncuadres: 1, status: 'RECHAZADO' },
          ],
          summary: { total: 2, selected: 1, rejected: 1, notInterested: 0, inProgress: 0 },
        },
      ]);
    });

    it('200 vazio para UUID inexistente; 500 `Erro interno` para id que não é UUID (LISTA); 401 e 403', async () => {
      const vazio = await get(`/api/workers/${UUID_INEXISTENTE}/cases`, admin.headers);
      expect([vazio.status, vazio.body]).toEqual([200, { success: true, data: [], summary: { total: 0, selected: 0, rejected: 0, notInterested: 0, inProgress: 0 } }]);
      expect((await get('/api/workers/nao-e-uuid/cases', admin.headers)).status).toBe(500);
      expect((await get(`/api/workers/${workerId}/cases`)).status).toBe(401);
      expect((await get(`/api/workers/${workerId}/cases`, comoWorker)).status).toBe(403);
    });
  });

  describe('#396 GET /api/cases/:caseNumber/encuadres', () => {
    it('200 com os 3 encuadres do caso A (1 do prestador + 2 de nome cru) e o resumo por resultado', async () => {
      const res = await get(`/api/cases/${CASO}/encuadres`, admin.headers);
      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data.caseNumber).toBe(CASO);
      expect(res.body.data.jobPostingId).toBe(vagaId);
      const porId = new Map<string, any>(res.body.data.encuadres.map((e: any) => [e.id, e]));
      expect([...porId.keys()].sort()).toEqual([encuadreAId, encuadreRawId, encuadreRaw2Id].sort());
      expect(porId.get(encuadreAId)).toEqual({
        id: encuadreAId, workerId, workerRawName: null, workerRawPhone: null, resultado: 'RECHAZADO', recruitmentDate: null,
        interviewDate: DATA('2026-11-10'), attended: null, acceptsCase: null, rejectionReason: null, redireccionamiento: null,
      });
      expect(porId.get(encuadreRawId)).toMatchObject({ workerId: null, workerRawName: 'Raw Sintetico', workerRawPhone: '5490000', resultado: 'AT_NO_ACEPTA' });
      expect(res.body.data.summary.total).toBe(3);
      expect(Object.keys(res.body.data).sort()).toEqual(['caseNumber', 'encuadres', 'jobPostingId', 'summary']);
      expect(res.body.data.summary.byResultado).toEqual({ RECHAZADO: 1, AT_NO_ACEPTA: 1, PENDIENTE: 1 });
    });

    it('404 `Caso N não encontrado` para caso inexistente; 400 `caseNumber inválido` para texto; 401 e 403', async () => {
      const inexistente = await get('/api/cases/987654321/encuadres', admin.headers);
      expect([inexistente.status, inexistente.body]).toEqual([404, { success: false, error: 'Caso 987654321 não encontrado' }]);
      const texto = await get('/api/cases/abc/encuadres', admin.headers);
      expect([texto.status, texto.body]).toEqual([400, { success: false, error: 'caseNumber inválido' }]);
      expect((await get(`/api/cases/${CASO}/encuadres`)).status).toBe(401);
      expect((await get(`/api/cases/${CASO}/encuadres`, comoWorker)).status).toBe(403);
    });
  });

  describe('#397 GET /api/cases/:caseNumber/workers', () => {
    it('200 agrupa por prestador (id, senão telefone cru): o prestador e o telefone cru com 2 encuadres', async () => {
      const res = await get(`/api/cases/${CASO}/workers`, admin.headers);
      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      const porChave = new Map<string, any>(res.body.data.map((w: any) => [w.workerId ?? w.rawPhone, w]));
      expect(porChave.get(workerId)).toEqual({
        workerId, rawName: null, rawPhone: null, totalEncuadres: 1, lastResultado: 'RECHAZADO', lastInterviewDate: DATA('2026-11-10'), status: 'RECHAZADO',
      });
      const cru = porChave.get('5490000');
      expect(cru).toMatchObject({ workerId: null, rawName: 'Raw Sintetico', rawPhone: '5490000', totalEncuadres: 2, lastInterviewDate: null });
      // O "último" é o 1º da lista que o banco devolve (sem ORDER BY garantido): o teste não fixa qual dos dois, só que é um deles.
      expect(['AT_NO_ACEPTA', 'PENDIENTE']).toContain(cru.lastResultado);
      expect(res.body.data).toHaveLength(2);
      expect(res.body.summary.totalWorkers).toBe(2);
      expect(res.body.summary.rejected).toBe(1);
      expect(res.body.summary.selected).toBe(0);
      expect(res.body.summary.notInterested + res.body.summary.inProgress).toBe(1);
    });

    it('404, 400, 401 e 403 como na irmã `/encuadres`', async () => {
      const inexistente = await get('/api/cases/987654321/workers', admin.headers);
      expect([inexistente.status, inexistente.body]).toEqual([404, { success: false, error: 'Caso 987654321 não encontrado' }]);
      const texto = await get('/api/cases/abc/workers', admin.headers);
      expect([texto.status, texto.body]).toEqual([400, { success: false, error: 'caseNumber inválido' }]);
      expect((await get(`/api/cases/${CASO}/workers`)).status).toBe(401);
      expect((await get(`/api/cases/${CASO}/workers`, comoWorker)).status).toBe(403);
    });
  });

  // ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
  describe('#455 PUT /api/workers/:id/occupation', () => {
    it('200 grava a ocupação e devolve {workerId, occupation}', async () => {
      const w = await novoPrestador();
      const res = await enviar('put', `/api/workers/${w}/occupation`, { occupation: 'NURSE' }, admin.headers);
      expect([res.status, res.body]).toEqual([200, { success: true, data: { workerId: w, occupation: 'NURSE' } }]);
      expect((await pool.query(`SELECT occupation FROM workers WHERE id = $1`, [w])).rows[0].occupation).toBe('NURSE');
    });

    it('400 com a lista de ocupações para valor inválido ou ausente — nada gravado', async () => {
      const w = await novoPrestador();
      for (const corpo of [{ occupation: 'DOCTOR' }, {}, { occupation: 'nurse' }]) {
        const res = await enviar('put', `/api/workers/${w}/occupation`, corpo, admin.headers);
        expect([res.status, res.body]).toEqual([400, { success: false, error: 'occupation inválido. Use: AT, CAREGIVER, NURSE, KINESIOLOGIST, PSYCHOLOGIST' }]);
      }
      expect((await pool.query(`SELECT occupation FROM workers WHERE id = $1`, [w])).rows[0].occupation).toBeNull();
    });

    it('200 para prestador INEXISTENTE (LISTA: o UPDATE não casa linha e a resposta finge sucesso) — nada criado', async () => {
      const res = await enviar('put', `/api/workers/${UUID_INEXISTENTE}/occupation`, { occupation: 'AT' }, admin.headers);
      expect([res.status, res.body]).toEqual([200, { success: true, data: { workerId: UUID_INEXISTENTE, occupation: 'AT' } }]);
      expect((await pool.query(`SELECT count(*)::int AS n FROM workers WHERE id = $1`, [UUID_INEXISTENTE])).rows[0].n).toBe(0);
    });

    it('401 sem token; 403 para role worker — nenhum dos dois grava', async () => {
      const w = await novoPrestador();
      expect((await enviar('put', `/api/workers/${w}/occupation`, { occupation: 'AT' })).status).toBe(401);
      expect((await enviar('put', `/api/workers/${w}/occupation`, { occupation: 'AT' }, comoWorker)).status).toBe(403);
      expect((await pool.query(`SELECT occupation FROM workers WHERE id = $1`, [w])).rows[0].occupation).toBeNull();
    });
  });

  describe('#453 PUT /api/workers/:id/doc-expiry', () => {
    const linha = async (w: string) =>
      (await pool.query(
        `SELECT criminal_record_expiry::text AS crim, insurance_expiry::text AS seg, professional_reg_expiry::text AS prof FROM worker_documents WHERE worker_id = $1`,
        [w],
      )).rows;

    it('200 cria a linha de worker_documents (upsert) e devolve as 3 validades; a data não mandada fica null', async () => {
      const w = await novoPrestador();
      expect(await linha(w)).toEqual([]);
      const res = await enviar('put', `/api/workers/${w}/doc-expiry`, { criminalRecordExpiry: '2031-01-01' }, admin.headers);
      expect([res.status, res.body]).toEqual([
        200,
        { success: true, data: { workerId: w, criminalRecordExpiry: DATA('2031-01-01'), insuranceExpiry: null, professionalRegExpiry: null } },
      ]);
      expect(await linha(w)).toEqual([{ crim: '2031-01-01', seg: null, prof: null }]);
    });

    it('2ª chamada com outra data não apaga a anterior; mandar null/vazio NÃO limpa (LISTA)', async () => {
      const w = await novoPrestador();
      await enviar('put', `/api/workers/${w}/doc-expiry`, { criminalRecordExpiry: '2031-01-01' }, admin.headers);
      const res = await enviar('put', `/api/workers/${w}/doc-expiry`, { insuranceExpiry: '2032-02-02', criminalRecordExpiry: null }, admin.headers);
      expect(res.status).toBe(200);
      expect(res.body.data).toEqual({ workerId: w, criminalRecordExpiry: DATA('2031-01-01'), insuranceExpiry: DATA('2032-02-02'), professionalRegExpiry: null });
      const vazio = await enviar('put', `/api/workers/${w}/doc-expiry`, {}, admin.headers);
      expect(vazio.status).toBe(200);
      expect(vazio.body.data.insuranceExpiry).toBe(DATA('2032-02-02'));
    });

    it('500 `Erro interno` para prestador inexistente (FK) e para data inválida (LISTA) — nenhuma linha criada', async () => {
      const inexistente = await enviar('put', `/api/workers/${UUID_INEXISTENTE}/doc-expiry`, { criminalRecordExpiry: '2031-01-01' }, admin.headers);
      expect([inexistente.status, inexistente.body]).toEqual([500, { success: false, error: 'Erro interno' }]);
      const w = await novoPrestador();
      const invalida = await enviar('put', `/api/workers/${w}/doc-expiry`, { criminalRecordExpiry: 'amanha' }, admin.headers);
      expect([invalida.status, invalida.body]).toEqual([500, { success: false, error: 'Erro interno' }]);
      expect(await linha(UUID_INEXISTENTE)).toEqual([]);
    });

    it('401 sem token; 403 para role worker', async () => {
      const w = await novoPrestador();
      expect((await enviar('put', `/api/workers/${w}/doc-expiry`, { criminalRecordExpiry: '2031-01-01' })).status).toBe(401);
      expect((await enviar('put', `/api/workers/${w}/doc-expiry`, { criminalRecordExpiry: '2031-01-01' }, comoWorker)).status).toBe(403);
      expect(await linha(w)).toEqual([]);
    });
  });

  describe('#458 GET /api/workers/docs-expiring', () => {
    it('200 com o prestador de documento vencido, as três datas e as flags', async () => {
      const w = await novoPrestador();
      await enviar('put', `/api/workers/${w}/doc-expiry`, { criminalRecordExpiry: '2020-01-15' }, admin.headers);
      const res = await get('/api/workers/docs-expiring', admin.headers);
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ success: true, total: res.body.data.length });
      expect(res.body.data.filter((d: { workerId: string }) => d.workerId === w)).toEqual([
        {
          workerId: w,
          criminalRecordExpiry: expect.stringMatching(/^2020-01-15T/),
          insuranceExpiry: null,
          professionalRegExpiry: null,
          criminalExpiringSoon: false,
          insuranceExpiringSoon: false,
          profregExpiringSoon: false,
          criminalExpired: true,
          insuranceExpired: false,
          profregExpired: false,
        },
      ]);
    });

    it('401 sem token; 403 para role worker', async () => {
      expect((await get('/api/workers/docs-expiring')).status).toBe(401);
      expect((await get('/api/workers/docs-expiring', comoWorker)).status).toBe(403);
    });
  });

  describe('#457 GET /api/workers/by-status/:status', () => {
    it('400 com a lista de status para valor inválido (o status é case-insensitive: `registered` passa do filtro)', async () => {
      const res = await get('/api/workers/by-status/BOGUS', admin.headers);
      expect([res.status, res.body]).toEqual([400, { success: false, error: 'Status inválido. Use: REGISTERED, INCOMPLETE_REGISTER, DISABLED' }]);
    });

    it('500 `Erro interno` para os 3 status válidos, em maiúsculas ou minúsculas (LISTA: a consulta lê colunas que não existem mais)', async () => {
      for (const status of ['REGISTERED', 'INCOMPLETE_REGISTER', 'DISABLED', 'registered']) {
        const res = await get(`/api/workers/by-status/${status}?limit=5`, admin.headers);
        expect([res.status, res.body]).toEqual([500, { success: false, error: 'Erro interno' }]);
      }
    });

    it('401 sem token; 403 para role worker', async () => {
      expect((await get('/api/workers/by-status/REGISTERED')).status).toBe(401);
      expect((await get('/api/workers/by-status/REGISTERED', comoWorker)).status).toBe(403);
    });
  });

  describe('#487 GET /api/workers/status-dashboard', () => {
    it('200 com a contagem por status = a do banco (prestadores não mesclados), rótulos fixos e total', async () => {
      await novoPrestador('INCOMPLETE_REGISTER');
      await novoPrestador('DISABLED');
      const res = await get('/api/workers/status-dashboard', admin.headers);
      const banco = await pool.query<{ status: string; n: number }>(`SELECT status, count(*)::int AS n FROM workers WHERE merged_into_id IS NULL GROUP BY status`);
      const n = (s: string): number => banco.rows.find((r) => r.status === s)?.n ?? 0;
      expect(n('REGISTERED')).toBeGreaterThanOrEqual(1);
      expect(n('INCOMPLETE_REGISTER')).toBeGreaterThanOrEqual(1);
      expect(n('DISABLED')).toBeGreaterThanOrEqual(1);
      expect([res.status, res.body]).toEqual([
        200,
        {
          success: true,
          data: {
            REGISTERED: { count: n('REGISTERED'), label: 'Cadastro completo' },
            INCOMPLETE_REGISTER: { count: n('INCOMPLETE_REGISTER'), label: 'Cadastro incompleto' },
            DISABLED: { count: n('DISABLED'), label: 'Desativados' },
            total: n('REGISTERED') + n('INCOMPLETE_REGISTER') + n('DISABLED'),
          },
        },
      ]);
    });

    it('401 sem token; 403 `Staff access required` para role worker', async () => {
      expect(await get('/api/workers/status-dashboard')).toEqual({ status: 401, body: { success: false, error: 'Authorization header required' } });
      expect(await get('/api/workers/status-dashboard', comoWorker)).toEqual({ status: 403, body: { success: false, error: 'Staff access required' } });
    });
  });

  // ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
  describe('#374 POST /api/admin/workers/:id/documents/ingest-from-url', () => {
    const rota = (id: string) => `/api/admin/workers/${id}/documents/ingest-from-url`;
    const documentos = async (w: string) =>
      (await pool.query(`SELECT count(*)::int AS n FROM worker_documents WHERE worker_id = $1`, [w])).rows[0].n;

    it('422 `Host blocked` quando o host não está na allowlist (vazia na stack de teste) — ANTES de qualquer download, nada gravado', async () => {
      const w = await novoPrestador();
      const res = await enviar('post', rota(w), { documentType: 'resume_cv', externalUrl: 'https://evil.example.com/cv.pdf' }, admin.headers);
      expect([res.status, res.body]).toEqual([422, { error: 'Host blocked', detail: 'Host not in allowlist: evil.example.com' }]);
      expect(await documentos(w)).toBe(0);
    });

    it('400 `Invalid body` com os detalhes do zod: campo faltando e URL inválida', async () => {
      const w = await novoPrestador();
      const faltando = await enviar('post', rota(w), { documentType: 'resume_cv' }, admin.headers);
      expect([faltando.status, faltando.body]).toEqual([400, { error: 'Invalid body', details: { formErrors: [], fieldErrors: { externalUrl: ['Required'] } } }]);
      const url = await enviar('post', rota(w), { documentType: 'resume_cv', externalUrl: 'not-a-url' }, admin.headers);
      expect(url.status).toBe(400);
      expect(url.body.error).toBe('Invalid body');
      expect(Object.keys(url.body.details.fieldErrors)).toEqual(['externalUrl']);
    });

    it('404 `Worker not found` para prestador inexistente; tipo inexistente com host bloqueado cai no mesmo 422 (LISTA)', async () => {
      const inexistente = await enviar('post', rota(UUID_INEXISTENTE), { documentType: 'resume_cv', externalUrl: 'https://evil.example.com/cv.pdf' }, admin.headers);
      expect([inexistente.status, inexistente.body]).toEqual([404, { error: 'Worker not found' }]);
      const w = await novoPrestador();
      const tipo = await enviar('post', rota(w), { documentType: 'tipo_que_nao_existe', externalUrl: 'https://evil.example.com/cv.pdf' }, admin.headers);
      expect([tipo.status, tipo.body]).toEqual([422, { error: 'Host blocked', detail: 'Host not in allowlist: evil.example.com' }]);
    });

    it('401 sem token e 401 SEM CORPO para role worker (LISTA: as outras rotas do grupo respondem 403 `Staff access required`); `X-Internal-Secret` não vale como credencial', async () => {
      const w = await novoPrestador();
      const corpo = { documentType: 'resume_cv', externalUrl: 'https://evil.example.com/cv.pdf' };
      const semToken = await enviar('post', rota(w), corpo);
      expect([semToken.status, semToken.body]).toEqual([401, { success: false, error: 'Authorization header required' }]);
      const worker = await enviar('post', rota(w), corpo, comoWorker);
      expect([worker.status, worker.body]).toEqual([401, '']);
      const interno = await enviar('post', rota(w), corpo, { 'X-Internal-Secret': 'test-secret-for-e2e-only' });
      expect([interno.status, interno.body]).toEqual([401, { success: false, error: 'Authorization header required' }]);
      expect(await documentos(w)).toBe(0);
    });
  });
});
