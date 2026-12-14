/**
 * Caracterização R3 (INCERTO) — OPERAÇÃO ADMINISTRATIVA, 6 rotas (T280 nº 85, 243, 50, 278, 398-400; card #72, T283).
 *
 *    85 POST /api/admin/integrations/anacare/patient-document   (staff; `patient_identity:create`, SEM `untilEnforced`)
 *   243 GET  /api/admin/pedidos-ia/contadores                    (admin; `pedidos_ia:read`, `untilEnforced: admin`)
 *    50 GET  /api/admin/costs/overview                           (admin; `platform_costs:read`, `untilEnforced: admin`)
 *   278 POST /api/admin/test-fixtures/cleanup                    (admin; `test_fixtures:execute`, `untilEnforced: admin`)
 *   398 GET  /api/docs   ·   399 GET /api/docs/_routes   ·   400 GET /api/docs/openapi.json   (públicas na stack de teste: `OPENAPI_PUBLIC=true`)
 *
 * Congela o que as rotas FAZEM HOJE no monólito: status, corpo, efeito no banco. HTTP real contra a API da stack de teste (token mock de staff AR),
 * Postgres real, nenhum mock de dado. Massa sintética `crr3-*`; DNIs fictícios `9000xxxx`; pedidos de IA numa janela de 2005 (nada mais vive lá).
 *
 * Efeitos para fora e como foram neutralizados:
 *   - 85 (Ana Care): o handler só chama `AnaCarePatientDocumentRepository` (tabela `ana_care_patient_document`); NÃO chama o Ana Care — é o fallback LOCAL que o módulo
 *     `anacare-hours` lê depois. `ANACARE_BASE_URL` da stack aponta para um stub inexistente (ECONNREFUSED) e `admin.ana.care` não resolve para fora.
 *   - 50 (BigQuery): a stack padrão NÃO tem BigQuery nem emulador (o override `docker-compose.bigquery-emulator.yml` é de outro job). O cliente `new BigQuery()` tenta obter
 *     token em `oauth2.googleapis.com` (127.0.0.1 em `extra_hosts`) e falha: a rota devolve 502 `billing_query_failed`. `bigquery.googleapis.com` foi ACRESCENTADO a
 *     `extra_hosts` (docker-compose.test.yml) e à lista do controle `scripts/rede-bloqueada-no-conteiner.cjs` (nenhum desses dois tinha o host). Só os ramos que NÃO chegam
 *     ao dado (guarda, `invalid_month`, 502 sem dado, 429) são caracterizados; o 200 com dado só existe no emulador (job de painel de custos) e fica FORA.
 *   - 278 (cleanup): APAGA dado `is_test` — o endpoint não filtra por dono, apaga TODO `is_test` do banco que não seja conta-base `qa.worker.*`. O teste só roda no banco efêmero da
 *     stack; prova que o que NÃO é `is_test` (prestador/vaga de controle) e o `is_test` de conta-base não mudam, e que a massa `is_test` `crr3-*` some.
 *   - 243, 398-400: só leem (banco / documento OpenAPI gerado em memória).
 *   - Prova de 0 chamada real: `espiarSockets()` no processo do teste (só loopback), com o controle do controle; o bloqueio dentro do contêiner é provado pelo passo
 *     `rede-bloqueada.controle` (`node - < scripts/rede-bloqueada-no-conteiner.cjs`, agora com `bigquery.googleapis.com`).
 *
 * LISTA (comportamento gravado como está, sem conserto):
 *   - 85 aceita RECRUTADORA (a família `admin.integrations`/`patient_identity` não está enforçada e a rota não tem `untilEnforced`): staff qualquer grava o DNI do paciente;
 *     o 409 de documento divergente devolve `documentType`, `registeredBy` e `registradoEm` do registro existente (não o número).
 *   - 243 `contadores`: a janela padrão são 28 semanas até agora; `de >= ate` e datas inválidas são 400 `INVALID_QUERY`; só admin lê (recrutadora 403).
 *   - 50 `costs/overview`: o limite de 10 s é em memória do PROCESSO e conta a tentativa que FALHA (um 502 já tranca a próxima por 10 s).
 *   - 398-400: sem token e sem papel nenhum, a documentação responde 200 (rota pública na stack de teste; em `production` sem `OPENAPI_PUBLIC` exigiria staff — não exercitável aqui).
 */
import { Pool } from 'pg';
import { randomUUID } from 'crypto';
import { clienteApi, novoPool } from './helpers/caracterizacaoL1';
import { espiarSockets, headersPrestador } from './helpers/caracterizacaoL5';
import { semearPrestadorR3, semearVagaR3, limparMassaR3 } from './helpers/caracterizacaoR3';
import { staffAuth, type StaffAuth } from './helpers/staffAuth';
import { waitForBackend } from './helpers';

const api = clienteApi();
const AREA = 'crr3-area';
const dormir = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

describe('R3 · incerto · operação administrativa — rotas 85, 243, 50, 278, 398-400 (caracterização pela borda)', () => {
  let pool: Pool;
  let admin: StaffAuth;
  let recrutadora: StaffAuth;
  const prestador = headersPrestador('crr3-prestador');
  const sockets = espiarSockets();
  const workers: string[] = [];

  beforeAll(async () => {
    pool = novoPool();
    await waitForBackend(api);
    admin = await staffAuth('crr3-op-admin', 'admin', 'AR');
    recrutadora = await staffAuth('crr3-op-rec', 'recruiter', 'AR');
  });
  afterAll(async () => {
    sockets.restaurar();
    await pool.query(`DELETE FROM ana_care_patient_document WHERE ana_care_patient_id LIKE 'crr3-%'`);
    await limparPedidos(pool);
    await limparMassaR3(pool, workers);
    await pool.end();
  });

  it('controle do controle: o espião de sockets VÊ um connect loopback e, nas rotas abaixo, o processo do teste só fala com a API local', async () => {
    const porta = Number(new URL(process.env.API_URL || 'http://localhost:8080').port) || 8080;
    await sockets.controleDoControle(porta);
    expect(sockets.destinos.length).toBeGreaterThan(0);
  });

  describe('85 POST /api/admin/integrations/anacare/patient-document', () => {
    const rota = '/api/admin/integrations/anacare/patient-document';
    const corpo = (n: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({ anaCarePatientId: `crr3-acp-${n}`, documentNumber: '90.000.001', ...extra });

    it('200 `{ data: { status: "registrado", record } }` normaliza o DNI (`90.000.001` → `90000001`), grava a linha e repetir (mesmo número, até formatado diferente) é `ja_registrado`', async () => {
      const r = await api.post(rota, corpo('a', { documentType: 'DNI' }), admin);
      expect(r.status).toBe(200);
      expect(r.data.data.status).toBe('registrado');
      expect(r.data.data.record).toMatchObject({ anaCarePatientId: 'crr3-acp-a', documentNumber: '90000001', documentType: 'DNI', registeredBy: admin.uid });
      const linhas = await pool.query(`SELECT document_number, document_type, registered_by FROM ana_care_patient_document WHERE ana_care_patient_id = 'crr3-acp-a'`);
      expect(linhas.rows).toEqual([{ document_number: '90000001', document_type: 'DNI', registered_by: admin.uid }]);
      for (const numero of ['90000001', '90.000.001', ' 90 000 001 ']) {
        const de_novo = await api.post(rota, corpo('a', { documentNumber: numero }), admin);
        expect([de_novo.status, de_novo.data.data.status, de_novo.data.data.record.id]).toEqual([200, 'ja_registrado', r.data.data.record.id]);
      }
      expect((await pool.query(`SELECT 1 FROM ana_care_patient_document WHERE ana_care_patient_id = 'crr3-acp-a'`)).rowCount).toBe(1);
    });

    it('409 `DocumentoJaRegistradoDivergenteError` quando o paciente já tem OUTRO número (nada é sobrescrito); o corpo do 409 diz QUEM registrou e QUANDO, mas não ecoa o número do documento', async () => {
      const r = await api.post(rota, corpo('a', { documentNumber: '90000002' }), admin);
      expect(r.status).toBe(409);
      expect(r.data).toMatchObject({ success: false, error: 'DocumentoJaRegistradoDivergenteError', message: expect.stringContaining('guard 2') });
      expect(r.data.data).toEqual({ anaCarePatientId: 'crr3-acp-a', documentoExistente: { documentType: 'DNI', registeredBy: admin.uid, registradoEm: expect.any(String) } });
      expect(JSON.stringify(r.data)).not.toContain('90000001');
      expect((await pool.query(`SELECT document_number FROM ana_care_patient_document WHERE ana_care_patient_id = 'crr3-acp-a'`)).rows[0].document_number).toBe('90000001');
    });

    it('422 `DocumentoInvalidoError` para DNI fora de 7/8 dígitos; 400 `AnaCarePatientIdAusenteError` para id só de espaços; 400 `Invalid request body` (zod) para campos ausentes — nada é gravado', async () => {
      const ruim = await api.post(rota, corpo('b', { documentNumber: 'abc' }), admin);
      expect([ruim.status, ruim.data.error]).toEqual([422, 'DocumentoInvalidoError']);
      const curto = await api.post(rota, corpo('b', { documentNumber: '123456' }), admin);
      expect([curto.status, curto.data.error]).toEqual([422, 'DocumentoInvalidoError']);
      const semId = await api.post(rota, { anaCarePatientId: '   ', documentNumber: '90000003' }, admin);
      expect([semId.status, semId.data.error]).toEqual([400, 'AnaCarePatientIdAusenteError']);
      const vazio = await api.post(rota, {}, admin);
      expect([vazio.status, vazio.data]).toEqual([400, { success: false, error: 'Invalid request body', details: { formErrors: [], fieldErrors: { anaCarePatientId: ['Required'], documentNumber: ['Required'] } } }]);
      expect((await pool.query(`SELECT 1 FROM ana_care_patient_document WHERE ana_care_patient_id = 'crr3-acp-b'`)).rowCount).toBe(0);
    });

    it('LISTA: recrutadora também grava (200); prestador 403 `Staff access required`; sem token 401', async () => {
      const rec = await api.post(rota, corpo('rec', { documentNumber: '90000004' }), recrutadora);
      expect([rec.status, rec.data.data.status, rec.data.data.record.registeredBy]).toEqual([200, 'registrado', recrutadora.uid]);
      const prest = await api.post(rota, corpo('p'), prestador);
      expect([prest.status, prest.data]).toEqual([403, { success: false, error: 'Staff access required' }]);
      expect((await api.post(rota, corpo('p'))).status).toBe(401);
      expect((await pool.query(`SELECT 1 FROM ana_care_patient_document WHERE ana_care_patient_id = 'crr3-acp-p'`)).rowCount).toBe(0);
    });
  });

  describe('243 GET /api/admin/pedidos-ia/contadores', () => {
    const rota = '/api/admin/pedidos-ia/contadores';
    const JANELA = 'de=2005-01-03T00:00:00.000Z&ate=2005-02-07T00:00:00.000Z';
    beforeAll(async () => {
      await limparPedidos(pool);
      const { rows } = await pool.query<{ id: string }>(
        `INSERT INTO agentes.reportes (autor, operador, area, caso, janela_de, janela_ate, observacao) VALUES ('crr3', 'crr3', $1, 'meta', '2005-01-03', '2005-02-07', 'crr3') RETURNING id`, [AREA]);
      const reporte = rows[0].id;
      // 4 pedidos LIMPOS (aceitar sem comentário na versão 1) em 2 semanas + 1 PENDENTE (sem decisão); depois 1 CONTESTAÇÃO (`descrever`) na 3ª semana
      await pedido(reporte, '2005-01-11T15:00:00Z', 'limpa');
      await pedido(reporte, '2005-01-12T15:00:00Z', 'limpa');
      await pedido(reporte, '2005-01-18T15:00:00Z', 'limpa');
      await pedido(reporte, '2005-01-19T15:00:00Z', 'limpa');
      await pedido(reporte, '2005-01-20T15:00:00Z', 'pendente');
    });

    async function pedido(reporteId: string, criadoEm: string, classe: 'limpa' | 'pendente' | 'contestacao'): Promise<void> {
      const p = await pool.query<{ id: string }>(
        `INSERT INTO agentes.pedidos (assunto, descricao, autor, area, grave_gatilho, registro_versao, criado_em) VALUES ('crr3', 'crr3', 'crr3', $1, 'nenhum', 'r1', $2) RETURNING id`, [AREA, criadoEm]);
      const pedidoId = p.rows[0].id;
      await pool.query(`INSERT INTO agentes.pedido_origens (pedido_id, reporte_id) VALUES ($1, $2)`, [pedidoId, reporteId]);
      const a = await pool.query<{ id: string }>(
        `INSERT INTO agentes.pedido_atitudes (pedido_id, versao, degrau, conteudo, caso_teste, metrica_alvo, janela, gatilho_rollback) VALUES ($1, 1, 1, 'crr3', 'caso', 'metrica', '7d', 'rollback') RETURNING id`, [pedidoId]);
      if (classe === 'pendente') return;
      await pool.query(
        `INSERT INTO agentes.pedido_eventos (pedido_id, atitude_id, acao, actor_uid, actor_kind, comentario) VALUES ($1, $2, $3, 'crr3', 'humano', $4)`,
        [pedidoId, a.rows[0].id, classe === 'limpa' ? 'aceitar' : 'descrever', classe === 'limpa' ? null : 'crr3']);
    }

    it('admin: 200 `{ data: { contador1, contador2, janela } }`; a janela de 2005 conta 5 pedidos (4 limpos em 2 semanas válidas, 1 pendente) só no contador 1 (origem = reporte); `janela` ecoa `de`/`ate`', async () => {
      const r = await api.get(`${rota}?${JANELA}`, admin);
      expect(r.status).toBe(200);
      expect(r.data.data.janela).toEqual({ de: '2005-01-03T00:00:00.000Z', ate: '2005-02-07T00:00:00.000Z' });
      expect(r.data.data.contador1).toEqual({ semanasValidasSeguidas: 2, reguaSemanas: 4, atingiuRegua: false, ultimaContestacaoSemana: null, pendentes: 1, pedidos: 5 });
      expect(r.data.data.contador2).toEqual({ semanasValidasSeguidas: 0, reguaSemanas: 26, atingiuRegua: false, ultimaContestacaoSemana: null, pendentes: 0, pedidos: 0 });
    });

    it('uma contestação zera a sequência e marca a semana; a janela padrão são 28 semanas até agora; `de >= ate` e data inválida são 400 `INVALID_QUERY`', async () => {
      const { rows } = await pool.query<{ id: string }>(`SELECT id FROM agentes.reportes WHERE area = $1`, [AREA]);
      await pedido(rows[0].id, '2005-01-26T15:00:00Z', 'contestacao');
      const r = await api.get(`${rota}?${JANELA}`, admin);
      expect(r.data.data.contador1).toEqual({ semanasValidasSeguidas: 0, reguaSemanas: 4, atingiuRegua: false, ultimaContestacaoSemana: '2005-01-24', pendentes: 1, pedidos: 6 });
      const padrao = await api.get(rota, admin);
      const { de, ate } = padrao.data.data.janela;
      expect(new Date(ate).getTime() - new Date(de).getTime()).toBe(28 * 7 * 24 * 3600 * 1000);
      expect(Math.abs(Date.now() - new Date(ate).getTime())).toBeLessThan(60_000);
      for (const qs of ['de=2005-02-07T00:00:00.000Z&ate=2005-01-03T00:00:00.000Z', 'de=2005-01-03T00:00:00.000Z&ate=2005-01-03T00:00:00.000Z', 'de=ontem']) {
        const ruim = await api.get(`${rota}?${qs}`, admin);
        expect([ruim.status, ruim.data]).toEqual([400, { success: false, code: 'INVALID_QUERY' }]);
      }
    });

    it('recrutadora: 403 `Admin access required`; prestador: 403 `Staff access required`; sem token: 401', async () => {
      const rec = await api.get(rota, recrutadora);
      expect([rec.status, rec.data]).toEqual([403, { success: false, error: 'Admin access required' }]);
      const prest = await api.get(rota, prestador);
      expect([prest.status, prest.data]).toEqual([403, { success: false, error: 'Staff access required' }]);
      expect((await api.get(rota)).status).toBe(401);
    });
  });

  describe('50 GET /api/admin/costs/overview', () => {
    const rota = '/api/admin/costs/overview';

    it('400 `invalid_month` para mês fora de `YYYY-MM` (e a tentativa NÃO conta no limite de 10 s); recrutadora 403 `Admin access required`; prestador 403; sem token 401', async () => {
      for (const mes of ['abc', '2026-13', '202611']) {
        const r = await api.get(`${rota}?month=${mes}`, admin);
        expect([r.status, r.data]).toEqual([400, { success: false, code: 'invalid_month' }]);
      }
      const rec = await api.get(`${rota}?month=2026-11`, recrutadora);
      expect([rec.status, rec.data]).toEqual([403, { success: false, error: 'Admin access required' }]);
      const prest = await api.get(`${rota}?month=2026-11`, prestador);
      expect([prest.status, prest.data]).toEqual([403, { success: false, error: 'Staff access required' }]);
      expect((await api.get(`${rota}?month=2026-11`)).status).toBe(401);
    });

    it('mês válido SEM BigQuery na stack: 502 `billing_query_failed` (sem texto cru do BigQuery) e a tentativa seguinte, dentro de 10 s, é 429 `sync_rate_limited` com `Retry-After`; nada sai do processo do teste', async () => {
      await dormir(10_500); // o limite é por processo da API e conta a tentativa que falha: outro arquivo pode ter gasto a janela
      const primeira = await api.get(`${rota}?month=2026-11`, admin);
      expect([primeira.status, primeira.data]).toEqual([502, { success: false, code: 'billing_query_failed' }]);
      const segunda = await api.get(`${rota}?month=2026-11`, admin);
      expect(segunda.status).toBe(429);
      expect(segunda.data).toEqual({ success: false, code: 'sync_rate_limited', retryAfterSeconds: expect.any(Number) });
      expect(segunda.data.retryAfterSeconds).toBeGreaterThanOrEqual(1);
      expect(segunda.data.retryAfterSeconds).toBeLessThanOrEqual(10);
      expect(segunda.headers['retry-after']).toBe(String(segunda.data.retryAfterSeconds));
      expect(sockets.foraDeLoopback()).toEqual([]);
    }, 40_000);
  });

  describe('278 POST /api/admin/test-fixtures/cleanup', () => {
    const rota = '/api/admin/test-fixtures/cleanup';
    const contagens = async (): Promise<{ workers: number; vagas: number; comEmailBase: number }> => ({
      workers: (await pool.query(`SELECT count(*)::int AS n FROM workers WHERE NOT is_test`)).rows[0].n,
      vagas: (await pool.query(`SELECT count(*)::int AS n FROM job_postings WHERE NOT is_test`)).rows[0].n,
      comEmailBase: (await pool.query(`SELECT count(*)::int AS n FROM workers WHERE is_test AND lower(btrim(email)) LIKE 'qa.worker.%@enlite.test'`)).rows[0].n,
    });

    let testeW = '';
    it('recrutadora 403 `Admin access required`, prestador 403 `Staff access required`, sem token 401 — e NADA é apagado', async () => {
      const teste = await semearPrestadorR3(pool);
      testeW = teste;
      workers.push(teste);
      await pool.query(`UPDATE workers SET is_test = true WHERE id = $1`, [teste]);
      const rec = await api.post(rota, {}, recrutadora);
      expect([rec.status, rec.data]).toEqual([403, { success: false, error: 'Admin access required' }]);
      const prest = await api.post(rota, {}, prestador);
      expect([prest.status, prest.data]).toEqual([403, { success: false, error: 'Staff access required' }]);
      expect((await api.post(rota, {})).status).toBe(401);
      expect((await pool.query(`SELECT 1 FROM workers WHERE id = $1`, [teste])).rowCount).toBe(1);
    });

    it('admin: 200 `{ data: { deleted: { 9 contagens } } }` apaga o `is_test` (prestador + vaga + filhos) e NÃO toca o que não é `is_test` nem a conta-base', async () => {
      const controleW = await semearPrestadorR3(pool);
      workers.push(controleW);
      const controleV = await semearVagaR3(pool, 'cleanup-controle', { caso: 930301 });
      const testeV = await semearVagaR3(pool, 'cleanup-teste', { caso: 930302 });
      await pool.query(`UPDATE job_postings SET is_test = true WHERE id = $1`, [testeV]);
      await pool.query(`INSERT INTO worker_service_areas (worker_id, latitude, longitude, state, city, country) VALUES ($1, -34.6, -58.4, 'crr3-prov', 'crr3-cid', 'AR')`, [testeW]);
      const baseEmail = `qa.worker.at@enlite.test`;
      const jaTinhaBase = (await pool.query(`SELECT 1 FROM workers WHERE lower(btrim(email)) = $1`, [baseEmail])).rowCount === 1;
      const conta = jaTinhaBase ? null : await semearPrestadorR3(pool);
      if (conta) {
        workers.push(conta);
        await pool.query(`UPDATE workers SET is_test = true, email = $2 WHERE id = $1`, [conta, baseEmail]);
      }
      const antes = await contagens();
      const r = await api.post(rota, {}, admin);
      expect(r.status).toBe(200);
      expect(Object.keys(r.data.data.deleted).sort()).toEqual(['encuadres', 'job_postings', 'messaging_outbox', 'worker_availability', 'worker_blocked_applications', 'worker_documents', 'worker_job_applications', 'worker_service_areas', 'workers']);
      expect(r.data.data.deleted.workers).toBeGreaterThanOrEqual(1);
      expect(r.data.data.deleted.job_postings).toBeGreaterThanOrEqual(1);
      expect(r.data.data.deleted.worker_service_areas).toBeGreaterThanOrEqual(1);
      expect((await pool.query(`SELECT 1 FROM workers WHERE id = $1`, [testeW])).rowCount).toBe(0);
      expect((await pool.query(`SELECT 1 FROM job_postings WHERE id = $1`, [testeV])).rowCount).toBe(0);
      expect((await pool.query(`SELECT 1 FROM worker_service_areas WHERE worker_id = $1`, [testeW])).rowCount).toBe(0);
      expect((await pool.query(`SELECT 1 FROM workers WHERE id = $1`, [controleW])).rowCount).toBe(1);
      expect((await pool.query(`SELECT 1 FROM job_postings WHERE id = $1`, [controleV])).rowCount).toBe(1);
      expect(await contagens()).toEqual(antes);
      if (conta) expect((await pool.query(`SELECT 1 FROM workers WHERE id = $1`, [conta])).rowCount).toBe(1);
    });

    it('LISTA: sem nada `is_test` sobrando, o segundo `cleanup` responde 200 com `workers: 0` e `job_postings: 0` (idempotente)', async () => {
      const r = await api.post(rota, {}, admin);
      expect([r.status, r.data.data.deleted.workers, r.data.data.deleted.job_postings]).toEqual([200, 0, 0]);
    });
  });

  describe('398-400 GET /api/docs, /api/docs/_routes, /api/docs/openapi.json', () => {
    it('400 `openapi.json`: 200 com o documento OpenAPI 3 gerado (info + paths das rotas de analytics e do catálogo), SEM token', async () => {
      const r = await api.get('/api/docs/openapi.json');
      expect(r.status).toBe(200);
      expect(r.headers['content-type']).toMatch(/application\/json/);
      expect(r.data).toMatchObject({ openapi: '3.0.0', info: { title: 'Enlite worker-functions API', version: '1.0.0' } });
      expect(Object.keys(r.data.paths)).toEqual(expect.arrayContaining(['/analytics/workers', '/analytics/dedup/candidates']));
    });

    it('399 `_routes`: 200 `{ count, routes[{ method, expressPath, openApiPath }] }` com as rotas realmente montadas — inclui as desta caracterização e NÃO inclui `POST /analytics/dedup/run`', async () => {
      const r = await api.get('/api/docs/_routes');
      expect(r.status).toBe(200);
      expect(r.data.count).toBe(r.data.routes.length);
      const tem = (metodo: string, caminho: string): boolean => r.data.routes.some((x: { method: string; expressPath: string }) => x.method === metodo && x.expressPath === caminho);
      expect(tem('GET', '/analytics/workers')).toBe(true);
      expect(tem('POST', '/api/admin/test-fixtures/cleanup')).toBe(true);
      expect(tem('POST', '/api/admin/integrations/anacare/patient-document')).toBe(true);
      expect(tem('POST', '/analytics/dedup/run')).toBe(false);
      expect(r.data.routes[0]).toEqual({ method: expect.any(String), expressPath: expect.any(String), openApiPath: expect.any(String) });
    });

    it('398 `/api/docs/`: 200 HTML do Swagger UI (`<title>Enlite worker-functions · API docs</title>`), SEM token; staff e prestador também entram', async () => {
      for (const quem of [undefined, admin, prestador]) {
        const r = quem ? await api.get('/api/docs/', quem) : await api.get('/api/docs/');
        expect(r.status).toBe(200);
        expect(r.headers['content-type']).toMatch(/text\/html/);
        expect(String(r.data)).toContain('<title>Enlite worker-functions · API docs</title>');
      }
      expect(await api.get(`/api/docs/${randomUUID()}`).then((x) => x.status)).toBe(404);
    });
  });

  it('fecho: em todas as rotas acima o processo do teste só abriu conexão com loopback (0 chamada real a Groq, KMS, Ana Care ou BigQuery)', () => {
    expect(sockets.foraDeLoopback()).toEqual([]);
  });
});

/** Apaga a massa de pedidos de IA da área `crr3-area` (filhos antes dos pais; a conexão do teste é a de admin, o app é INSERT-only). */
async function limparPedidos(pool: Pool): Promise<void> {
  const ids = `(SELECT id FROM agentes.pedidos WHERE area = '${AREA}')`;
  await pool.query(`DELETE FROM agentes.pedido_eventos WHERE pedido_id IN ${ids}`);
  await pool.query(`DELETE FROM agentes.pedido_atitudes WHERE pedido_id IN ${ids}`);
  await pool.query(`DELETE FROM agentes.pedido_origens WHERE pedido_id IN ${ids}`);
  await pool.query(`DELETE FROM agentes.pedidos WHERE area = '${AREA}'`);
  await pool.query(`DELETE FROM agentes.reportes WHERE area = '${AREA}'`);
}
