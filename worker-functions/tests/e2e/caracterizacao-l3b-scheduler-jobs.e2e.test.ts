/**
 * Caracterização L3b (scheduler-service) — grupo VAGAS DO SITE (scraper de jobs.enlite.health; 2 rotas; T280 nº 428 e 430; card #72, T283).
 *
 *   428 GET  /api/jobs           (pública, sem token; lê o cache em memória ou raspa o site)
 *   430 POST /api/jobs/refresh   (staff; força nova raspagem)
 *
 * Congela o que as rotas FAZEM HOJE no monólito, para o scheduler-service passar no mesmo teste: status e forma do corpo.
 * HTTP real (listener numa porta efêmera, o MESMO `JobsController` do `src/index.ts`, guarda de staff de produção), sem banco de dado de negócio.
 *
 * Efeito para fora SEM PORTA ([JOBSCRAPER], classe F): `JobScraperService` tem a URL fixa e chama `axios.get` direto; o contêiner da API
 * de teste NÃO bloqueia esse host (não está no `extra_hosts`). Por isso estas duas rotas rodam EM PROCESSO: o jest carrega
 * `scripts/rede-bloqueada-em-teste.cjs`, que destrói todo socket para destino fora de loopback, e a rota é gravada COM A CHAMADA BLOQUEADA
 * (é o único estado alcançável sem mexer em código de produção; o 200 com vagas raspadas NÃO está caracterizado aqui — só a T287, que cria a
 * porta, o alcança).
 * Prova de 0 chamada real: (1) o guard do setup; (2) o `net.Socket.connect` é espiado e TODA tentativa de conexão das duas rotas vai para
 * `jobs.enlite.health` e termina bloqueada (nenhuma resposta de site, que viraria 200).
 *
 * LISTA (comportamento gravado como está, sem conserto):
 *   - sob `USE_MOCK_AUTH` (a stack de teste) o `POST /api/jobs/refresh` responde 401 até para staff válido: o mock autentica por lista de prefixos e `/api/jobs` está nela.
 *     Por isso este arquivo decodifica o token mock num shim antes do `requireStaff()` real; em produção o guard é o do Firebase.
 *   - falha da fonte externa responde 500 com o texto cru do erro interno em `message` (`Failed to scrape jobs from external source`), nos dois verbos.
 *   - `GET /api/jobs` não tem rate limit (a irmã `/api/public/v1/jobs` tem) e dispara uma raspagem de até 10 páginas por chamada quando o cache expirou.
 *   - o cache (5 min, em memória do processo) só é preenchido por raspagem BEM-SUCEDIDA; um erro nunca o preenche, então aqui o caminho `cached`/`stale` é inalcançável.
 */
import net from 'net';
import { Pool } from 'pg';
import { TENANT_E2E, tokenMock, montarAppDeFamilia, limparIamFixtures, type AppDeFamilia } from './helpers/permissionFamilyHarness';

const DATABASE_URL = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || 'postgresql://enlite_admin:enlite_password@localhost:5432/enlite_e2e';
const UID_ADMIN = 'crl3b-jobs-admin';

const envAnterior: Record<string, string | undefined> = {};
const setEnv = (k: string, v: string): void => {
  if (!(k in envAnterior)) envAnterior[k] = process.env[k];
  process.env[k] = v;
};

describe('L3b · scheduler · vagas do site — 2 rotas (caracterização pela borda, fonte externa bloqueada)', () => {
  let app: AppDeFamilia;
  let pool: Pool;
  const tentativas: string[] = [];
  const connectOriginal = net.Socket.prototype.connect;

  async function chamar(metodo: string, caminho: string, headers: Record<string, string> = {}): Promise<{ status: number; body: any }> {
    const res = await fetch(`${app.url}${caminho}`, { method: metodo, headers });
    return { status: res.status, body: await res.json().catch(() => ({})) };
  }

  /** Destinos fora de loopback tentados até agora (as chamadas do próprio teste ao listener local não contam). */
  const externas = (): string[] => tentativas.filter((h) => !['localhost', '127.0.0.1', '::1'].includes(h));

  beforeAll(async () => {
    pool = new Pool({ connectionString: DATABASE_URL });
    await limparIamFixtures(pool, { uids: [UID_ADMIN], grupos: [] });
    // `requireStaff()` confere a conta no banco (D294: staff = users.account_type 'staff'); sem a linha a resposta é 401.
    await pool.query(`INSERT INTO users (firebase_uid, email, role, status, is_active, tenant_id) VALUES ($1, 'crl3b-jobs-admin@e2e.local', 'admin', 'ACTIVE', true, $2)`, [UID_ADMIN, TENANT_E2E]);
    setEnv('USE_MOCK_AUTH', 'true');
    setEnv('PERMISSION_ENGINE_ENABLED', 'false');
    setEnv('DATABASE_URL', DATABASE_URL);

    // Espia por CIMA do guard de rede do setup: registra o destino e deixa o guard decidir (o guard destrói o socket de terceiro).
    (net.Socket.prototype as any).connect = function espiao(this: net.Socket, ...args: any[]) {
      const first = Array.isArray(args[0]) ? args[0][0] : args[0];
      const host = first !== null && typeof first === 'object' ? first.host || 'localhost' : typeof args[1] === 'string' ? args[1] : 'localhost';
      tentativas.push(String(host));
      return (connectOriginal as any).apply(this, args);
    };

    const { JobsController } = await import('../../src/modules/worker/interfaces/controllers/JobsController');
    app = await montarAppDeFamilia({
      enforcedRoutes: 'admin.patients',
      montarRotas: ({ app: express, auth }) => {
        const jobs = new JobsController();
        // O `mockAuthMiddleware` trata todo caminho que COMEÇA em `/api/jobs` como público (lista de prefixos) e por isso nunca preenche o usuário do
        // `/api/jobs/refresh`: sob USE_MOCK_AUTH nem o staff válido passa (401). Em produção a autenticação é a real. Este shim só decodifica o MESMO
        // token mock para o `requireStaff()` de produção rodar de verdade nesta rota.
        express.use('/api/jobs/refresh', (req, _res, next) => {
          const m = /^Bearer mock_(.+)$/.exec(req.headers.authorization ?? '');
          if (m) (req as any).user = JSON.parse(Buffer.from(m[1], 'base64').toString('utf8'));
          next();
        });
        // Mesmas duas linhas do `src/index.ts` (GET público; POST atrás de `requireStaff()`).
        express.get('/api/jobs', (req, res) => { void jobs.getJobs(req, res); });
        express.post('/api/jobs/refresh', auth.requireStaff(), (req, res) => { void jobs.refreshJobs(req, res); });
      },
    });
  }, 30000);

  afterAll(async () => {
    (net.Socket.prototype as any).connect = connectOriginal;
    await app?.fechar();
    const { DatabaseConnection } = await import('@shared/database/DatabaseConnection');
    await DatabaseConnection.getInstance().close();
    await limparIamFixtures(pool, { uids: [UID_ADMIN], grupos: [] });
    await pool.end();
    for (const [k, v] of Object.entries(envAnterior)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  describe('#428 GET /api/jobs', () => {
    it('pública (sem token) e, com o site inalcançável e cache vazio, 500 `Failed to fetch jobs` com a mensagem interna crua (LISTA)', async () => {
      const res = await chamar('GET', '/api/jobs');
      expect([res.status, res.body]).toEqual([
        500,
        { success: false, error: 'Failed to fetch jobs', message: 'Failed to scrape jobs from external source' },
      ]);
    });
  });

  describe('#430 POST /api/jobs/refresh', () => {
    it('401 sem token — o guard de staff roda antes de qualquer raspagem (o corpo é o do guard, `Authentication required`)', async () => {
      const antes = externas().length;
      const res = await chamar('POST', '/api/jobs/refresh');
      expect(res.status).toBe(401);
      expect(externas().length).toBe(antes);
    });

    it('403 `Staff access required` para role worker — antes de qualquer raspagem', async () => {
      const antes = externas().length;
      const res = await chamar('POST', '/api/jobs/refresh', { Authorization: tokenMock('crl3b-jobs-worker', 'worker') });
      expect([res.status, res.body]).toEqual([403, { success: false, error: 'Staff access required' }]);
      expect(externas().length).toBe(antes);
    });

    it('staff com o site inalcançável: 500 `Failed to refresh jobs` com a mensagem interna crua (LISTA)', async () => {
      const res = await chamar('POST', '/api/jobs/refresh', { Authorization: tokenMock(UID_ADMIN, 'admin', 'AR') });
      expect([res.status, res.body]).toEqual([
        500,
        { success: false, error: 'Failed to refresh jobs', message: 'Failed to scrape jobs from external source' },
      ]);
    });
  });

  describe('prova de 0 chamada real', () => {
    it('toda tentativa de conexão das duas rotas foi para jobs.enlite.health (e o guard a bloqueou: nenhum 200 com vagas)', () => {
      expect(externas().length).toBeGreaterThanOrEqual(2); // GET + POST staff tentaram
      expect([...new Set(externas())]).toEqual(['jobs.enlite.health']);
    });
  });
});
