/**
 * Caracterização R3 (INCERTO) — ANALYTICS DE PRESTADORES E VAGAS, 5 rotas (T280 nº 15, 16, 11, 12, 14; card #72, T283).
 *
 *   15 GET /analytics/workers                         (staff; `analytics:read`)
 *   16 GET /analytics/workers/:workerId/vacancies     (staff; `analytics:read`)
 *   11 GET /analytics/vacancies                       (staff; `analytics:read`)
 *   12 GET /analytics/vacancies/:id                   (staff; `analytics:read`)
 *   14 GET /analytics/vacancies/case/:caseNumber      (staff; `analytics:read`)
 *
 * Congela o que as rotas FAZEM HOJE no monólito: status, corpo, efeito do dado do banco no corpo. HTTP real contra a API da stack de teste
 * (token mock de staff AR), Postgres real, nenhum mock de dado. Massa sintética: prestadores `crr3-w-*` ("Prestador Sintetico",
 * `semearWorkerSintetico`), paciente `crr3-pac-*`, vagas `crr3-*` com `case_number` 93xxxx.
 *
 * Efeitos para fora: NENHUM. As 5 rotas só leem o Postgres (`workers`, `worker_documents`, `job_postings`, `encuadres`, `worker_job_applications`).
 * `/analytics/workers` é AGREGADO do banco inteiro: o teste mede o DELTA que a massa `crr3-*` causa (antes × depois), nunca o valor absoluto.
 *
 * LISTA (comportamento gravado como está, sem conserto):
 *   - Erro de banco vira 500 COM `error: <mensagem do Postgres>` (vaza o texto do driver): `:id`/`:workerId` não-UUID e `limit`/`offset` não-numéricos.
 *   - `/workers/:workerId/vacancies` devolve `firstName`/`lastName` sempre `null` e `registrationCompleted: false` (fixos no código, mesmo com ficha completa);
 *     o e-mail do prestador sai sob `analytics:read`; prestador ABSORVIDO num merge responde 404 `Worker não encontrado`.
 *   - `/vacancies` e `/vacancies/:id` ignoram vaga SEM `case_number` e vaga apagada (`deleted_at`); a lista é por `case_number` crescente.
 *   - `totalIncompleteRegistration` da vaga conta TODO prestador ligado a ela (candidatura ou encuadre, não absorvido), com cadastro completo ou não: aqui 2 REGISTERED,
 *     igual a `totalInterested`; `interviewDate` sai à meia-noite UTC (a coluna é `date`); a candidatura abre o encuadre por trigger (o funil conta os dois).
 *   - `/analytics/workers` conta `missingDocuments` por `documents_status NOT IN ('submitted','verified')` OU ausência de linha em `worker_documents`;
 *     `verified` não é valor válido do CHECK da tabela, então documento `approved` (aprovado) CONTINUA contado como "faltando".
 */
import { Pool } from 'pg';
import { clienteApi, novoPool, UUID_INEXISTENTE } from './helpers/caracterizacaoL1';
import { headersPrestador } from './helpers/caracterizacaoL5';
import { limparMassaR3, ligarPrestadorAVagaR3, semearPacienteR3, semearPrestadorR3, semearVagaR3 } from './helpers/caracterizacaoR3';
import { staffAuth, type StaffAuth } from './helpers/staffAuth';
import { waitForBackend } from './helpers';

const api = clienteApi();

describe('R3 · incerto · analytics de prestadores e vagas — rotas 15, 16, 11, 12, 14 (caracterização pela borda)', () => {
  let pool: Pool;
  let admin: StaffAuth;
  let recrutadora: StaffAuth;
  const prestador = headersPrestador('crr3-prestador');
  const workers: string[] = [];
  const v = { a: '', b: '', apagada: '', semCaso: '' };
  let pacienteId = '';
  let w1 = '';
  let w2 = '';
  let absorvido = '';

  beforeAll(async () => {
    pool = novoPool();
    await waitForBackend(api);
    admin = await staffAuth('crr3-an-admin', 'admin', 'AR');
    recrutadora = await staffAuth('crr3-an-rec', 'recruiter', 'AR');
    pacienteId = await semearPacienteR3(pool, 'an');
    v.a = await semearVagaR3(pool, 'vaga-a', { caso: 930001, paciente: pacienteId, coordenador: 'crr3-coord' });
    v.b = await semearVagaR3(pool, 'vaga-b', { caso: 930002, status: 'CLOSED' });
    v.apagada = await semearVagaR3(pool, 'vaga-apagada', { caso: 930003, apagada: true });
    v.semCaso = await semearVagaR3(pool, 'vaga-sem-caso');
    w1 = await semearPrestadorR3(pool, { registrado: true });
    w2 = await semearPrestadorR3(pool, { registrado: true });
    absorvido = await semearPrestadorR3(pool);
    workers.push(w1, w2, absorvido);
    await pool.query(`UPDATE workers SET merged_into_id = $2 WHERE id = $1`, [absorvido, w1]);
    await ligarPrestadorAVagaR3(pool, w1, v.a, { candidatura: true, encuadre: { resultado: 'SELECCIONADO', attended: true, data: '2026-01-15T12:00:00Z' } });
    await ligarPrestadorAVagaR3(pool, w1, v.b, { candidatura: true });
    await ligarPrestadorAVagaR3(pool, w2, v.a, { encuadre: { resultado: null, attended: null } });
  });
  afterAll(async () => {
    await pool.query(`UPDATE workers SET merged_into_id = NULL WHERE id = ANY($1::uuid[])`, [workers]);
    await limparMassaR3(pool, workers);
    await pool.end();
  });

  describe('15 GET /analytics/workers', () => {
    it('staff (admin e recrutadora): 200 `{ data: { total, byWorkerStatus, registrationCompleted, registrationPending, missingDocuments } }`; a massa move os contadores pelo DELTA esperado', async () => {
      const lido = async (): Promise<Record<string, any>> => (await api.get('/analytics/workers', admin)).data.data;
            const antes = await lido();
      // `completeWorkerProfile` deixa w1/w2 com linha em worker_documents SEM status entregue: contam em "faltando". `submitted` sai (-1);
      // LISTA: `approved` (o valor que o CHECK da tabela permite) CONTINUA em "faltando" — a consulta exclui `submitted`/`verified`, e `verified` não existe no CHECK.
      await pool.query(`UPDATE worker_documents SET documents_status = 'approved' WHERE worker_id = $1`, [w1]);
      await pool.query(`UPDATE worker_documents SET documents_status = 'submitted' WHERE worker_id = $1`, [w2]);
      const entregues = await lido();
      expect(entregues.missingDocuments - antes.missingDocuments).toBe(-1);
      // prestador pendente (nome nulo) e SEM linha em worker_documents: +1 em total, +1 em pendentes, +1 em "faltando"
      const pendente = await semearPrestadorR3(pool);
      workers.push(pendente);
      await pool.query(`UPDATE workers SET first_name_encrypted = NULL WHERE id = $1`, [pendente]);
      const depois = await lido();
      expect(Object.keys(depois).sort()).toEqual(['byWorkerStatus', 'missingDocuments', 'registrationCompleted', 'registrationPending', 'total']);
      expect(depois.total - entregues.total).toBe(1);
      expect(depois.registrationPending - entregues.registrationPending).toBe(1);
      expect(depois.registrationCompleted - entregues.registrationCompleted).toBe(0);
      expect(depois.missingDocuments - entregues.missingDocuments).toBe(1);
      const porStatus = (o: Record<string, any>): number => Object.values(o.byWorkerStatus as Record<string, number>).reduce((s, n) => s + n, 0);
      expect(porStatus(depois)).toBe(depois.total);
      const rec = await api.get('/analytics/workers', recrutadora);
      expect([rec.status, rec.data.success]).toEqual([200, true]);
    });

    it('prestador: 403 `Staff access required`; sem token: 401 — e o prestador ABSORVIDO num merge não entra em `total`', async () => {
      const prest = await api.get('/analytics/workers', prestador);
      expect([prest.status, prest.data]).toEqual([403, { success: false, error: 'Staff access required' }]);
      expect((await api.get('/analytics/workers')).status).toBe(401);
      const antes = (await api.get('/analytics/workers', admin)).data.data.total;
      await pool.query(`UPDATE workers SET merged_into_id = NULL WHERE id = $1`, [absorvido]);
      const solto = (await api.get('/analytics/workers', admin)).data.data.total;
      await pool.query(`UPDATE workers SET merged_into_id = $2 WHERE id = $1`, [absorvido, w1]);
      expect(solto - antes).toBe(1);
    });
  });

  describe('16 GET /analytics/workers/:workerId/vacancies', () => {
    it('200 `{ data: { workerId, email, firstName, lastName, registrationCompleted, vacancies[] } }`: encuadre + candidatura sem encuadre, mais recente primeiro; LISTA: nome nulo e `registrationCompleted: false` fixos', async () => {
      const r = await api.get(`/analytics/workers/${w1}/vacancies`, recrutadora);
      expect(r.status).toBe(200);
      const d = r.data.data;
      expect(d).toMatchObject({ workerId: w1, email: expect.stringMatching(/^crr3-w-.*@e2e\.local$/), firstName: null, lastName: null, registrationCompleted: false });
      expect(d.vacancies).toEqual([
        { jobPostingId: v.a, caseNumber: 930001, patientName: 'Paciente', caseStatus: 'SEARCHING', resultado: 'SELECCIONADO', attended: true, interviewDate: '2026-01-15T00:00:00.000Z', registrationCompleted: false },
        { jobPostingId: v.b, caseNumber: 930002, patientName: null, caseStatus: 'CLOSED', resultado: null, attended: null, interviewDate: null, registrationCompleted: false },
      ]);
    });

    it('prestador sem vaga: `vacancies: []`; vaga APAGADA some da lista; 404 `Worker não encontrado` para UUID inexistente e para ficha absorvida', async () => {
      const apagada = await semearVagaR3(pool, 'vaga-apagada-w', { caso: 930004, apagada: true });
      await ligarPrestadorAVagaR3(pool, w2, apagada, { candidatura: true });
      const r = await api.get(`/analytics/workers/${w2}/vacancies`, admin);
      expect(r.data.data.vacancies.map((x: { jobPostingId: string }) => x.jobPostingId)).toEqual([v.a]);
      for (const id of [UUID_INEXISTENTE, absorvido]) {
        const nao = await api.get(`/analytics/workers/${id}/vacancies`, admin);
        expect([nao.status, nao.data]).toEqual([404, { success: false, error: 'Worker não encontrado' }]);
      }
    });

    it('LISTA: `:workerId` não-UUID responde 500 com a mensagem do Postgres; prestador 403; sem token 401', async () => {
      const ruim = await api.get('/analytics/workers/nao-e-uuid/vacancies', admin);
      expect([ruim.status, ruim.data]).toEqual([500, { success: false, error: 'invalid input syntax for type uuid: "nao-e-uuid"' }]);
      expect((await api.get(`/analytics/workers/${w1}/vacancies`, prestador)).status).toBe(403);
      expect((await api.get(`/analytics/workers/${w1}/vacancies`)).status).toBe(401);
    });
  });

  describe('11 GET /analytics/vacancies', () => {
    it('200 `{ count, data[] }` por `case_number` crescente; vaga apagada e vaga sem `case_number` ficam de fora; cada item traz os totais do funil', async () => {
      const r = await api.get('/analytics/vacancies?limit=500', admin);
      expect(r.status).toBe(200);
      expect(r.data.count).toBe(r.data.data.length);
      const minhas = r.data.data.filter((x: { jobPostingId: string }) => [v.a, v.b, v.apagada, v.semCaso].includes(x.jobPostingId));
      expect(minhas.map((x: { jobPostingId: string }) => x.jobPostingId)).toEqual([v.a, v.b]);
      expect(minhas[0]).toEqual({
        jobPostingId: v.a, caseNumber: 930001, patientName: 'Paciente', caseStatus: 'SEARCHING', priority: null, dependency: null, coordinatorName: 'crr3-coord',
        isCovered: false, totalInterested: 2, totalPreScreened: 1, totalInterviewed: 2, totalApproved: 1, totalRejected: 0, totalNoAcepta: 0, totalPending: 1, totalIncompleteRegistration: 2,
      });
    });

    it('`status` filtra, `limit`/`offset` paginam e o prestador/ausência de token são barrados (403/401)', async () => {
      const fechadas = await api.get('/analytics/vacancies?status=CLOSED&limit=500', admin);
      const ids = fechadas.data.data.map((x: { jobPostingId: string }) => x.jobPostingId);
      expect(ids).toContain(v.b);
      expect(ids).not.toContain(v.a);
      expect((await api.get('/analytics/vacancies?limit=1', admin)).data.count).toBe(1);
      expect((await api.get('/analytics/vacancies?limit=500&offset=100000', admin)).data).toEqual({ success: true, count: 0, data: [] });
      expect((await api.get('/analytics/vacancies', prestador)).status).toBe(403);
      expect((await api.get('/analytics/vacancies')).status).toBe(401);
    });

    it('LISTA: `limit` não-numérico responde 500 com a mensagem do Postgres', async () => {
      const r = await api.get('/analytics/vacancies?limit=abc', admin);
      expect([r.status, r.data]).toEqual([500, { success: false, error: 'invalid input syntax for type bigint: "NaN"' }]);
    });
  });

  describe('12 GET /analytics/vacancies/:id', () => {
    it('200 `{ data }` com os totais da vaga; 404 `Vaga não encontrada` para UUID inexistente, vaga apagada e vaga sem `case_number`', async () => {
      const r = await api.get(`/analytics/vacancies/${v.a}`, recrutadora);
      expect(r.status).toBe(200);
      expect(r.data.data).toMatchObject({ jobPostingId: v.a, caseNumber: 930001, patientName: 'Paciente', totalInterested: 2, totalApproved: 1, totalPending: 1 });
      for (const id of [UUID_INEXISTENTE, v.apagada, v.semCaso]) {
        const nao = await api.get(`/analytics/vacancies/${id}`, admin);
        expect([nao.status, nao.data]).toEqual([404, { success: false, error: 'Vaga não encontrada' }]);
      }
    });

    it('LISTA: `:id` não-UUID responde 500 com a mensagem do Postgres; prestador 403; sem token 401', async () => {
      const ruim = await api.get('/analytics/vacancies/nao-e-uuid', admin);
      expect([ruim.status, ruim.data]).toEqual([500, { success: false, error: 'invalid input syntax for type uuid: "nao-e-uuid"' }]);
      expect((await api.get(`/analytics/vacancies/${v.a}`, prestador)).status).toBe(403);
      expect((await api.get(`/analytics/vacancies/${v.a}`)).status).toBe(401);
    });
  });

  describe('14 GET /analytics/vacancies/case/:caseNumber', () => {
    it('200 `{ data }` pelo número do caso; 404 `Vaga CASO <n> não encontrada` (também para caso de vaga apagada); 400 `caseNumber inválido` para texto', async () => {
      const r = await api.get('/analytics/vacancies/case/930001', admin);
      expect([r.status, r.data.data.jobPostingId, r.data.data.caseNumber]).toEqual([200, v.a, 930001]);
      const apagada = await api.get('/analytics/vacancies/case/930003', admin);
      expect([apagada.status, apagada.data]).toEqual([404, { success: false, error: 'Vaga CASO 930003 não encontrada' }]);
      const ruim = await api.get('/analytics/vacancies/case/abc', admin);
      expect([ruim.status, ruim.data]).toEqual([400, { success: false, error: 'caseNumber inválido' }]);
    });

    it('LISTA: `parseInt` aceita lixo depois do número (`930001abc` acha o caso 930001); prestador 403; sem token 401', async () => {
      const r = await api.get('/analytics/vacancies/case/930001abc', admin);
      expect([r.status, r.data.data.jobPostingId]).toEqual([200, v.a]);
      expect((await api.get('/analytics/vacancies/case/930001', prestador)).status).toBe(403);
      expect((await api.get('/analytics/vacancies/case/930001')).status).toBe(401);
    });
  });
});
