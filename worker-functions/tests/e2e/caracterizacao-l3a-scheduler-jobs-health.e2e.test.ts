/**
 * Caracterização L3a (scheduler-service) — grupo JOBS PÚBLICOS + HEALTH (3 rotas; T280 nº 429, 431, 490; card #72, T283).
 *
 *   429 GET  /api/jobs           (pública)        431 POST /api/jobs/refresh (staff)        490 GET /health (pública)
 *
 * HTTP real contra a API da stack de teste. Efeito para fora: 429 e 431 chamam o scraper do portal `jobs.enlite.health`
 * (`JobScraperService`, URL fixa, `axios.get` direto — "sem porta?" = SIM, T280). NÃO há porta para stubar (isso é a T287), então
 * o comportamento é gravado COM A CHAMADA BLOQUEADA: `docker-compose.test.yml` resolve `jobs.enlite.health` para 127.0.0.1 dentro
 * do contêiner da API (conexão recusada na hora; nada sai da máquina). Sem o bloqueio, este teste faria scraping de um site real.
 * O ramo de sucesso (200 com a lista de vagas) NÃO é alcançável sem porta: fica sem teste, de propósito.
 *
 * LISTA (comportamento gravado como está, sem conserto):
 *   - 431 `/api/jobs/refresh`: na stack de teste (USE_MOCK_AUTH) o `MockAuthMiddleware` trata o caminho como público (`startsWith('/api/jobs')`)
 *     e não lê o token mock: TODO staff mock leva 403. O handler (scraping + 500) NÃO é alcançável aqui; o teste grava só 401/403. No código
 *     a rota exige apenas `requireStaff()` (sem célula ABAC): em prd qualquer staff, até `recruiter`, dispara scraping de até 10 páginas.
 *   - 500 de 429 devolve `message` com o texto interno do erro (`Failed to scrape jobs from external source`) ao cliente.
 *   - 429 é PÚBLICA e dispara scraping sem cache enquanto não houver sucesso anterior: cada GET sem cache é uma ida ao site externo.
 *
 * Massa: nenhuma (as rotas não leem banco). Sem PII.
 */
import { staffAuth } from './helpers/staffAuth';
import { clienteApi } from './helpers/caracterizacaoL1';

describe('L3a · jobs públicos + health — 3 rotas (caracterização pela borda)', () => {
  const api = clienteApi();
  let admin: Awaited<ReturnType<typeof staffAuth>>;
  let recruiter: Awaited<ReturnType<typeof staffAuth>>;

  beforeAll(async () => {
    admin = await staffAuth('crl3a-jobs-admin', 'admin');
    recruiter = await staffAuth('crl3a-jobs-recruiter', 'recruiter');
  });

  describe('T280 #490 — GET /health', () => {
    it('200 sem token, corpo { status: "healthy", timestamp ISO } e nada além disso', async () => {
      const res = await api.get('/health');
      expect(res.status).toBe(200);
      expect(Object.keys(res.data).sort()).toEqual(['status', 'timestamp']);
      expect(res.data.status).toBe('healthy');
      expect(new Date(res.data.timestamp).toISOString()).toBe(res.data.timestamp);
    });

    it('o mesmo corpo com token de staff (a rota ignora a identidade)', async () => {
      const res = await api.get('/health', { headers: admin.headers });
      expect(res.status).toBe(200);
      expect(res.data.status).toBe('healthy');
    });
  });

  describe('T280 #429 — GET /api/jobs', () => {
    it('pública (sem token): scraper bloqueado → 500 { success:false, error, message } e NENHUMA vaga no corpo', async () => {
      const res = await api.get('/api/jobs');
      expect(res.status).toBe(500);
      expect(res.data).toEqual({
        success: false,
        error: 'Failed to fetch jobs',
        message: 'Failed to scrape jobs from external source',
      });
      // Prova de 0 chamada real: se o portal tivesse respondido, o corpo seria 200 com `data`/`count`/`cached`.
      expect(res.data).not.toHaveProperty('data');
      expect(res.data).not.toHaveProperty('count');
    });

    it('com token de staff o resultado é o mesmo (a rota é pública; a identidade não muda nada)', async () => {
      const res = await api.get('/api/jobs', { headers: recruiter.headers });
      expect(res.status).toBe(500);
      expect(res.data.error).toBe('Failed to fetch jobs');
    });

    it('sem sucesso anterior não há cache: uma segunda chamada falha igual (não vira 200 "stale")', async () => {
      const res = await api.get('/api/jobs');
      expect(res.status).toBe(500);
      expect(res.data).not.toHaveProperty('stale');
      expect(res.data).not.toHaveProperty('cached');
    });
  });

  describe('T280 #431 — POST /api/jobs/refresh', () => {
    it('401 sem token', async () => {
      const res = await api.post('/api/jobs/refresh', {});
      expect(res.status).toBe(401);
    });

    it('LISTA: admin com token mock → 403 "Staff access required" (a stack de teste NÃO alcança o handler de refresh)', async () => {
      // `MockAuthMiddleware.publicPaths` usa `req.path.startsWith('/api/jobs')`: `/api/jobs/refresh` cai na lista de rotas públicas, o
      // token `mock_*` nem é lido, `req.user` fica sem papel e `requireStaff()` recusa. Em prd (Firebase real) o admin passa — mas aqui
      // o 500 do scraper bloqueado (ramo do handler) não é alcançável pela borda com auth mock. O que o serviço novo herda: 401/403.
      const res = await api.post('/api/jobs/refresh', {}, { headers: admin.headers });
      expect(res.status).toBe(403);
      expect(res.data).toEqual({ success: false, error: 'Staff access required' });
    });

    it('LISTA: recruiter → o mesmo 403 (o papel não é lido; só some a identidade)', async () => {
      const res = await api.post('/api/jobs/refresh', {}, { headers: recruiter.headers });
      expect(res.status).toBe(403);
      expect(res.data).toEqual({ success: false, error: 'Staff access required' });
    });

    it('o 403 não executou o scraper: o GET /api/jobs seguinte continua 500 sem cache', async () => {
      await api.post('/api/jobs/refresh', {}, { headers: admin.headers });
      const res = await api.get('/api/jobs');
      expect(res.status).toBe(500);
      expect(res.data).not.toHaveProperty('stale');
    });
  });
});
