/**
 * Caracterização R3 (INCERTO) — DASHBOARD DE ANALYTICS E DEDUP, 5 rotas (T280 nº 4, 8, 7, 9, 10; card #72, T283).
 *
 *    4 GET  /analytics/dashboard/global          (staff; `dashboard:read`)
 *    8 GET  /analytics/dashboard/zones           (staff; `dashboard:read`)
 *    7 GET  /analytics/dashboard/zone-analytics  (staff; `dashboard_zones:read`)
 *    9 GET  /analytics/dedup/candidates          (staff; `dedup:read`)
 *   10 POST /analytics/dedup/run                 (rota REMOVIDA — ver abaixo)
 *
 * Congela o que as rotas FAZEM HOJE no monólito: status, corpo, efeito do dado do banco no corpo. HTTP real contra a API da stack de teste
 * (token mock de staff AR), Postgres real, nenhum mock de dado. Massa sintética `crr3-*` (paciente "Paciente Sintetico", prestadores "Prestador Sintetico").
 * Os agregados são do BANCO INTEIRO: o teste mede o DELTA que a massa causa (antes × depois), nunca o valor absoluto.
 *
 * Efeitos para fora e como foram neutralizados:
 *   - 10 `POST /analytics/dedup/run` chamava o Groq LLM (API paga) + KMS. A rota NÃO EXISTE mais no `main` (D923: a rotina de LLM saiu; `analyticsRoutes.ts`
 *     só tem `GET /dedup/candidates`): responde 404 `Cannot POST` (HTML do Express) para staff e 401 sem token. O teste GRAVA essa ausência; não há
 *     ramo de LLM a caracterizar, então nenhuma chamada ao Groq é possível (e nenhum host novo foi preciso).
 *   - 7 `zone-analytics` usa o blind index (`BlindIndexService`, Secret Manager em produção): a stack roda em `testMode` (NODE_ENV=test → chave fixa, sem rede) e
 *     `secretmanager.googleapis.com` resolve para 127.0.0.1 em `extra_hosts`. 9 `dedup/candidates` toca KMS (cripto de campo) só depois da consulta que já falha (ver LISTA).
 *   - 4, 8: só leem o Postgres.
 *
 * LISTA (comportamento gravado como está, sem conserto):
 *   - 9 `GET /analytics/dedup/candidates` responde SEMPRE 500 `column "match_reason" does not exist`: a consulta do repositório ordena por `match_reason` e a view
 *     `v_potential_duplicate_workers` não tem a coluna. A rota está quebrada desde que a rotina de dedup foi reescrita (D923), e vaza o texto do Postgres.
 *   - 10 a rota some do código mas segue na lista de rotas "incerto" (fora do `main`): o teste existe para morrer se alguém a ressuscitar.
 *   - 4 `global`: `country` default 'AR'; `startDate`/`endDate` só filtram os dois contadores de PRESTADOR (por `created_at`), nunca os casos nem as publicações.
 *     "Postulantes" = prestadores REGISTERED, "candidatos em progresso" = INCOMPLETE_REGISTER (o nome da chave fala em Talentum, o filtro não).
 *   - 8 `zones`: vaga sem paciente ou paciente sem bairro cai em `nullCount` (e não em `zonas`); `pct` é sobre `validTotal`, `pctOfTotal` sobre `total`.
 *   - 7 `zone-analytics`: `profession` fora do enum é 400 `Parâmetro profession inválido`; prestador sem `sex_bidx` conta em `availability` mas em nenhum bucket de sexo.
 */
import { Pool } from 'pg';
import { clienteApi, novoPool } from './helpers/caracterizacaoL1';
import { headersPrestador } from './helpers/caracterizacaoL5';
import { limparMassaR3, ligarPrestadorAVagaR3, semearPacienteR3, semearPrestadorR3, semearVagaR3 } from './helpers/caracterizacaoR3';
import { staffAuth, type StaffAuth } from './helpers/staffAuth';
import { waitForBackend } from './helpers';
import { BlindIndexService } from '../../src/shared/security/BlindIndexService';
import { normalizeSexValue } from '../../src/shared/utils/normalizeSexValue';

const api = clienteApi();
const ZONA = 'Mendoza';

describe('R3 · incerto · dashboard de analytics e dedup — rotas 4, 8, 7, 9, 10 (caracterização pela borda)', () => {
  const workers: string[] = [];
  const prestador = headersPrestador('crr3-dash-prestador');
  let pool: Pool;
  let admin: StaffAuth;
  let recrutadora: StaffAuth;

  const global = async (qs = ''): Promise<Record<string, any>> => (await api.get(`/analytics/dashboard/global${qs}`, admin)).data.data;
  const zonas = async (qs = ''): Promise<Record<string, any>> => (await api.get(`/analytics/dashboard/zones${qs}`, admin)).data.data;
  const zoneAnalytics = async (qs = ''): Promise<{ zones: Array<Record<string, any>>; unresolvedCount: number }> => (await api.get(`/analytics/dashboard/zone-analytics${qs}`, admin)).data.data;

  beforeAll(async () => {
    pool = novoPool();
    await waitForBackend(api);
    admin = await staffAuth('crr3-dash-admin', 'admin', 'AR');
    recrutadora = await staffAuth('crr3-dash-rec', 'recruiter', 'AR');
  });
  afterAll(async () => {
    await limparMassaR3(pool, workers);
    await pool.end();
  });

  describe('4 GET /analytics/dashboard/global', () => {
    it('200 com as 8 chaves do painel; a massa (3 vagas ativas, 1 encerrada, 1 apagada; 1 REGISTERED, 1 INCOMPLETE; 1 encuadre atendido) move os contadores pelo DELTA esperado', async () => {
      const antes = await global();
      expect(Object.keys(antes).sort()).toEqual(['activeCasesCount', 'busquedaCount', 'candidatosEnProgresoCount', 'cantidadEncuadres', 'postulantesInTalentumCount', 'pubChartData', 'reemplazoCount', 'totalPubs']);
      const busca = await semearVagaR3(pool, 'dash-busca', { status: 'SEARCHING', caso: 930101 });
      await semearVagaR3(pool, 'dash-reemplazo', { status: 'SEARCHING_REPLACEMENT', caso: 930102 });
      await semearVagaR3(pool, 'dash-rapida', { status: 'RAPID_RESPONSE', caso: 930103 });
      await semearVagaR3(pool, 'dash-fechada', { status: 'CLOSED', caso: 930104 });
      await semearVagaR3(pool, 'dash-apagada', { status: 'SEARCHING', caso: 930105, apagada: true });
      const registrado = await semearPrestadorR3(pool, { registrado: true });
      const incompleto = await semearPrestadorR3(pool);
      workers.push(registrado, incompleto);
      await ligarPrestadorAVagaR3(pool, registrado, busca, { encuadre: { resultado: 'SELECCIONADO', attended: true, data: '2026-01-15' } });
      const depois = await global();
      expect(depois.activeCasesCount - antes.activeCasesCount).toBe(3);
      expect(depois.busquedaCount - antes.busquedaCount).toBe(1);
      expect(depois.reemplazoCount - antes.reemplazoCount).toBe(1);
      expect(depois.postulantesInTalentumCount - antes.postulantesInTalentumCount).toBe(1);
      expect(depois.candidatosEnProgresoCount - antes.candidatosEnProgresoCount).toBe(1);
      expect(depois.cantidadEncuadres - antes.cantidadEncuadres).toBe(1);
      expect(depois.totalPubs).toBe(depois.pubChartData.reduce((s: number, p: { value: number }) => s + p.value, 0));
    });

    it('`country` troca o escopo (BR não enxerga a massa AR); `startDate` no futuro zera só os contadores de prestador — os casos continuam', async () => {
      const br = await global('?country=BR');
      const ar = await global('?country=AR');
      expect(ar.activeCasesCount - br.activeCasesCount).toBeGreaterThanOrEqual(3);
      const futuro = await global('?startDate=2999-01-01');
      expect([futuro.postulantesInTalentumCount, futuro.candidatosEnProgresoCount]).toEqual([0, 0]);
      expect(futuro.activeCasesCount).toBe(ar.activeCasesCount);
    });

    it('recrutadora lê (200); prestador 403 `Staff access required`; sem token 401', async () => {
      expect((await api.get('/analytics/dashboard/global', recrutadora)).status).toBe(200);
      const prest = await api.get('/analytics/dashboard/global', prestador);
      expect([prest.status, prest.data]).toEqual([403, { success: false, error: 'Staff access required' }]);
      expect((await api.get('/analytics/dashboard/global')).status).toBe(401);
    });
  });

  describe('8 GET /analytics/dashboard/zones', () => {
    it('200 `{ zonas[], nullCount, nullPct, total, validTotal, maxCount }`: o bairro do paciente vira zona; vaga sem paciente e paciente sem bairro caem em `nullCount`; apagada não conta', async () => {
      const antes = await zonas();
      const comZona = await semearPacienteR3(pool, 'zona', { zona: 'crr3-zona' });
      const semZona = await semearPacienteR3(pool, 'sem-zona');
      await semearVagaR3(pool, 'zona-1', { caso: 930201, paciente: comZona });
      await semearVagaR3(pool, 'zona-2', { caso: 930202, paciente: comZona, status: 'CLOSED' });
      await semearVagaR3(pool, 'zona-3', { caso: 930203, paciente: semZona });
      await semearVagaR3(pool, 'zona-4', { caso: 930204 });
      await semearVagaR3(pool, 'zona-5', { caso: 930205, paciente: comZona, apagada: true });
      const depois = await zonas();
      expect(Object.keys(depois).sort()).toEqual(['maxCount', 'nullCount', 'nullPct', 'total', 'validTotal', 'zonas']);
      const minha = depois.zonas.find((z: { name: string }) => z.name === 'crr3-zona');
      expect(minha).toMatchObject({ name: 'crr3-zona', count: 2 });
      expect(minha.pct).toBe(Math.round((2 / depois.validTotal) * 100));
      expect(minha.pctOfTotal).toBe(Math.round((2 / depois.total) * 100));
      expect(depois.nullCount - antes.nullCount).toBe(2);
      expect(depois.total - antes.total).toBe(4);
      expect(depois.validTotal - antes.validTotal).toBe(2);
      expect(depois.nullPct).toBe(((depois.nullCount / depois.total) * 100).toFixed(1));
      expect(depois.zonas.map((z: { count: number }) => z.count)).toEqual([...depois.zonas.map((z: { count: number }) => z.count)].sort((a, b) => b - a));
    });

    it('`country=BR` não enxerga a massa AR; recrutadora lê (200); prestador 403; sem token 401', async () => {
      const br = await zonas('?country=BR');
      expect(br.zonas.map((z: { name: string }) => z.name)).not.toContain('crr3-zona');
      expect((await api.get('/analytics/dashboard/zones', recrutadora)).status).toBe(200);
      expect((await api.get('/analytics/dashboard/zones', prestador)).status).toBe(403);
      expect((await api.get('/analytics/dashboard/zones')).status).toBe(401);
    });
  });

  describe('7 GET /analytics/dashboard/zone-analytics', () => {
    it('200 `{ zones[], unresolvedCount }`: prestador REGISTERED com sexo conta em `availability` e no bucket do sexo; INCOMPLETE conta só no bucket; sem `sex_bidx` só em `availability`', async () => {
      const bidx = new BlindIndexService();
      const feminino = (await bidx.generateValueBidx(normalizeSexValue('female'))) as Buffer;
      const masculino = (await bidx.generateValueBidx(normalizeSexValue('male'))) as Buffer;
      const antes = (await zoneAnalytics()).zones.find((z) => z.zone === ZONA) ?? { patients: 0, workersMale: 0, workersFemale: 0, demand: 0, availability: 0 };
      const novo = async (sexo: Buffer | null, registrado: boolean): Promise<void> => {
        const id = await semearPrestadorR3(pool, { registrado });
        workers.push(id);
        await pool.query(`UPDATE workers SET sex_bidx = $2, profession = 'AT' WHERE id = $1`, [id, sexo]);
        await pool.query(`INSERT INTO worker_service_areas (worker_id, latitude, longitude, state, city, country) VALUES ($1, -32.9, -68.8, $2, 'crr3-cidade', 'AR')`, [id, ZONA]);
      };
      await novo(feminino, true);
      await novo(masculino, false);
      await novo(null, true);
      const depois = await zoneAnalytics();
      expect(Object.keys(depois).sort()).toEqual(['unresolvedCount', 'zones']);
      const z = depois.zones.find((x) => x.zone === ZONA);
      expect(Object.keys(z ?? {}).sort()).toEqual(['availability', 'demand', 'patients', 'workersFemale', 'workersMale', 'zone']);
      expect(z!.workersFemale - antes.workersFemale).toBe(1);
      expect(z!.workersMale - antes.workersMale).toBe(1);
      expect(z!.availability - antes.availability).toBe(2);
      expect(z!.patients - antes.patients).toBe(0);
      expect(depois.zones.map((x) => x.demand)).toEqual([...depois.zones.map((x) => x.demand)].sort((a, b) => b - a));
    });

    it('`?profession=AT` inclui a massa, `?profession=NURSE` a exclui; valor fora do enum é 400 `Parâmetro profession inválido`', async () => {
      const comAt = (await zoneAnalytics('?profession=AT')).zones.find((x) => x.zone === ZONA);
      const comNurse = (await zoneAnalytics('?profession=NURSE')).zones.find((x) => x.zone === ZONA);
      expect(comAt!.availability - (comNurse?.availability ?? 0)).toBeGreaterThanOrEqual(2);
      const ruim = await api.get('/analytics/dashboard/zone-analytics?profession=XX', admin);
      expect([ruim.status, ruim.data]).toEqual([400, { success: false, error: 'Parâmetro profession inválido' }]);
    });

    it('recrutadora lê (200); prestador 403 `Staff access required`; sem token 401', async () => {
      expect((await api.get('/analytics/dashboard/zone-analytics', recrutadora)).status).toBe(200);
      const prest = await api.get('/analytics/dashboard/zone-analytics', prestador);
      expect([prest.status, prest.data]).toEqual([403, { success: false, error: 'Staff access required' }]);
      expect((await api.get('/analytics/dashboard/zone-analytics')).status).toBe(401);
    });
  });

  describe('9 GET /analytics/dedup/candidates', () => {
    it('LISTA: staff (admin e recrutadora) recebe 500 `column "match_reason" does not exist` — a view `v_potential_duplicate_workers` não tem a coluna que a consulta ordena', async () => {
      for (const quem of [admin, recrutadora]) {
        const r = await api.get('/analytics/dedup/candidates', quem);
        expect([r.status, r.data]).toEqual([500, { success: false, error: 'column "match_reason" does not exist' }]);
      }
      const colunas = await pool.query(`SELECT column_name FROM information_schema.columns WHERE table_name = 'v_potential_duplicate_workers' AND column_name = 'match_reason'`);
      expect(colunas.rowCount).toBe(0);
    });

    it('prestador: 403 `Staff access required`; sem token: 401 (a guarda vem antes da consulta quebrada)', async () => {
      const prest = await api.get('/analytics/dedup/candidates', prestador);
      expect([prest.status, prest.data]).toEqual([403, { success: false, error: 'Staff access required' }]);
      expect((await api.get('/analytics/dedup/candidates')).status).toBe(401);
    });
  });

  describe('10 POST /analytics/dedup/run', () => {
    it('LISTA: a rota NÃO EXISTE (404 HTML `Cannot POST /analytics/dedup/run` para staff; 401 sem token) — nada chega ao Groq LLM nem ao KMS', async () => {
      for (const quem of [admin, recrutadora]) {
        const r = await api.post('/analytics/dedup/run', {}, quem);
        expect(r.status).toBe(404);
        expect(String(r.data)).toContain('Cannot POST /analytics/dedup/run');
      }
      expect((await api.post('/analytics/dedup/run', {})).status).toBe(401);
    });
  });
});
