import { Pool } from 'pg';
import {
  TENANT_E2E,
  tokenMock,
  montarAppDeFamilia,
  limparIamFixtures,
  grupoComCelulas,
  garantirCelula,
  type AppDeFamilia,
} from './helpers/permissionFamilyHarness';

/**
 * DUAS famílias num PR (task 3.5-A3) — HTTP real, banco real.
 *
 * Duas famílias pequenas juntas é desvio deliberado do "uma família por PR"
 * (design 6): 14 + 11 rotas com o padrão já fixado por quatro famílias não
 * justificam dois PRs. O que este arquivo prova, e é o que interessa aqui:
 *
 *  1. **As duas famílias são ligadas SEPARADAMENTE.** É a razão de a família
 *     existir como conceito: `PERMISSION_ENFORCED_ROUTES` liga uma e não a
 *     outra, e o app se comporta diferente nos dois prefixos ao mesmo tempo.
 *     Nenhuma família anterior pôde provar isso — todas as suítes tinham uma só.
 *  2. **`POST /analytics/dedup/run` não existe mais** (D923: a rotina automática por LLM saiu) — quem tem
 *     `dedup:execute` leva 404, não 200. A célula segue viva na família `admin.dedup` (fusão manual).
 *  3. **Células "vizinhas" não se cobrem**: `analytics:read` não abre o
 *     dashboard, e não abre `blocked-attempts` (`recruitment_blocked:read`).
 *     (O dashboard de recrutamento e a saúde saíram; `admin.recruitment` hoje
 *     governa só `blocked-attempts`.)
 *
 * ⚠️ Mock do jest é PROIBIDO aqui. A única substituição são os controllers.
 */

const DATABASE_URL =
  process.env.DATABASE_URL || 'postgresql://enlite_admin:enlite_password@localhost:5432/enlite_e2e';

describe('famílias admin.analytics e admin.recruitment sob decisão por célula (HTTP real, banco real)', () => {
  let pool: Pool;
  let app: AppDeFamilia;

  const U = {
    /** `analytics:read` apenas — vê os relatórios, não o dashboard. */
    analista: 'perm-a3-e2e-analista',
    /** `dashboard:read` apenas. */
    gestao: 'perm-a3-e2e-gestao',
    /** `recruitment_blocked:read` — o log de postulações bloqueadas. */
    recrutamento: 'perm-a3-e2e-recrutamento',
    /** `dedup:read|execute` — a fusão de cadastros. */
    dedup: 'perm-a3-e2e-dedup',
  };
  const GRUPOS = {
    analista: 'Perm A3 E2E Analista',
    gestao: 'Perm A3 E2E Gestão',
    recrutamento: 'Perm A3 E2E Recrutamento',
    dedup: 'Perm A3 E2E Dedup',
  };

  const envAnterior: Record<string, string | undefined> = {};
  function setEnv(chave: string, valor: string): void {
    if (!(chave in envAnterior)) envAnterior[chave] = process.env[chave];
    process.env[chave] = valor;
  }

  async function chamar(
    metodo: string,
    caminho: string,
    uid: string | null,
    alvo: AppDeFamilia = app,
  ): Promise<{ status: number; body: Record<string, unknown> }> {
    const res = await fetch(`${alvo.url}${caminho}`, {
      method: metodo,
      headers: {
        ...(uid ? { Authorization: tokenMock(uid) } : {}),
        'Content-Type': 'application/json',
      },
      ...(metodo === 'POST' ? { body: '{}' } : {}),
    });
    return { status: res.status, body: (await res.json().catch(() => ({}))) as Record<string, unknown> };
  }

  async function limpar(): Promise<void> {
    await limparIamFixtures(pool, { uids: Object.values(U), grupos: Object.values(GRUPOS) });
  }

  async function semear(): Promise<void> {
    await pool.query(
      `INSERT INTO users (firebase_uid, email, role, status, is_active, tenant_id) VALUES
         ($1, 'perm-a3-analista@e2e.local',     'admin', 'ACTIVE', true, $5),
         ($2, 'perm-a3-gestao@e2e.local',       'admin', 'ACTIVE', true, $5),
         ($3, 'perm-a3-recrutamento@e2e.local', 'admin', 'ACTIVE', true, $5),
         ($4, 'perm-a3-dedup@e2e.local',        'admin', 'ACTIVE', true, $5)`,
      [U.analista, U.gestao, U.recrutamento, U.dedup, TENANT_E2E],
    );

    // `recruitment_blocked:read` nasceu FORA do seed da 206: só entra em `iam.permissions` pelo sync do
    // catálogo no boot da API, que este harness não roda. `garantirCelula` é idempotente (ON CONFLICT DO NOTHING)
    // e a célula fica — é o que o sync faria em produção, e outras suítes dependem de ela existir.
    await garantirCelula(pool, { resource: 'recruitment_blocked', action: 'read', category: 'Recrutamento' });

    await grupoComCelulas(pool, { nome: GRUPOS.analista, uid: U.analista, celulas: [['analytics', 'read']] });
    await grupoComCelulas(pool, { nome: GRUPOS.gestao, uid: U.gestao, celulas: [['dashboard', 'read']] });
    await grupoComCelulas(pool, {
      nome: GRUPOS.recrutamento,
      uid: U.recrutamento,
      celulas: [['recruitment_blocked', 'read']],
    });
    await grupoComCelulas(pool, {
      nome: GRUPOS.dedup,
      uid: U.dedup,
      celulas: [
        ['dedup', 'read'],
        ['dedup', 'execute'],
      ],
    });
  }

  function marcadores() {
    const marca = (nome: string) => (_req: unknown, res: { json: (b: unknown) => void }) => res.json({ chegou: nome });
    const de = (ms: string[]) => Object.fromEntries(ms.map((m) => [m, marca(m)]));
    return {
      analytics: de(['getWorkerStats', 'getWorkersMissingDocuments', 'getWorkerVacancyEngagement',
        'listVacancies', 'getVacancyByCaseNumber', 'getVacancyIncompleteRegistrations', 'getVacancyById',
        'getDedupCandidates', 'getGlobalMetrics', 'getZoneMetrics',
        'getReemplazosMetrics', 'getManagementMetrics', 'getZoneAnalytics', 'getCaseMetrics']),
    };
  }

  async function subirApp(familiasEnforced: string): Promise<AppDeFamilia> {
    const { createAnalyticsRoutes, createRecruitmentRoutes } = await import('@modules/matching');
    const c = marcadores();
    return montarAppDeFamilia({
      enforcedRoutes: familiasEnforced,
      montarRotas: ({ app: express, auth, permissions }) => {
        express.use('/analytics', createAnalyticsRoutes(c.analytics as never, auth, permissions));
        express.use('/api', createRecruitmentRoutes(auth, permissions));
      },
    });
  }

  beforeAll(async () => {
    pool = new Pool({ connectionString: DATABASE_URL });
    await limpar();
    await semear();

    setEnv('USE_MOCK_AUTH', 'true');
    setEnv('PERMISSION_ENGINE_ENABLED', 'true');
    setEnv('PERMISSION_ENFORCED_ROUTES', 'admin.analytics;admin.recruitment');
    setEnv('PERMISSION_CACHE_TTL_MS', '0');
    setEnv('DATABASE_URL', DATABASE_URL);

    app = await subirApp('admin.analytics;admin.recruitment');
  }, 30000);

  afterAll(async () => {
    await app?.fechar();
    const { DatabaseConnection } = await import('@shared/database/DatabaseConnection');
    await DatabaseConnection.getInstance().close();
    await limpar();
    await pool.end();
    for (const [chave, valor] of Object.entries(envAnterior)) {
      if (valor === undefined) delete process.env[chave];
      else process.env[chave] = valor;
    }
  });

  describe('células vizinhas não se cobrem', () => {
    it('analytics:read abre os relatórios', async () => {
      expect(await chamar('GET', '/analytics/workers', U.analista)).toMatchObject({
        status: 200,
        body: { chegou: 'getWorkerStats' },
      });
    });

    it('… e NÃO abre o dashboard — dashboard:read é célula própria', async () => {
      const res = await chamar('GET', '/analytics/dashboard/global', U.analista);
      expect(res.status).toBe(403);
      expect(res.body).toMatchObject({ code: 'missing_cell' });
    });

    it('… e quem tem dashboard:read abre o dashboard e não os relatórios', async () => {
      expect(await chamar('GET', '/analytics/dashboard/global', U.gestao)).toMatchObject({
        status: 200,
        body: { chegou: 'getGlobalMetrics' },
      });
      expect((await chamar('GET', '/analytics/workers', U.gestao)).status).toBe(403);
    });

    it('recruitment_blocked:read abre blocked-attempts; analytics:read não', async () => {
      expect((await chamar('GET', '/api/admin/recruitment/blocked-attempts', U.recrutamento)).status).toBe(200);
      const negado = await chamar('GET', '/api/admin/recruitment/blocked-attempts', U.analista);
      expect(negado.status).toBe(403);
      expect(negado.body).toMatchObject({ code: 'missing_cell' });
    });

    it('recruitment_blocked:read não abre o dashboard de analytics', async () => {
      expect((await chamar('GET', '/analytics/dashboard/global', U.recrutamento)).status).toBe(403);
    });
  });

  describe('a rotina automática de deduplicação saiu (D923)', () => {
    it('POST /analytics/dedup/run responde 404 — nem quem tem dedup:execute a alcança', async () => {
      expect((await chamar('POST', '/analytics/dedup/run', U.dedup)).status).toBe(404);
    });

    it('quem só tem dedup:read ainda vê os candidatos', async () => {
      expect(await chamar('GET', '/analytics/dedup/candidates', U.dedup)).toMatchObject({
        status: 200,
        body: { chegou: 'getDedupCandidates' },
      });
    });
  });

  /**
   * O caso que só DUAS famílias no mesmo app conseguem provar: a flag liga uma e
   * não a outra, e o app se comporta diferente nos dois prefixos ao mesmo tempo.
   */
  describe('as duas famílias ligam SEPARADAMENTE — o que "família" significa', () => {
    it('com só admin.analytics enforced, recruitment passa para quem não tem célula nenhuma', async () => {
      const soAnalytics = await subirApp('admin.analytics');
      try {
        expect((await chamar('GET', '/analytics/dashboard/global', U.recrutamento, soAnalytics)).status)
          .toBe(403);
        // `admin.recruitment` fora do enforce → `untilEnforced: 'admin'` (usuário semeado é role admin).
        expect((await chamar('GET', '/api/admin/recruitment/blocked-attempts', U.analista, soAnalytics)).status)
          .toBe(200);
      } finally {
        await soAnalytics.fechar();
      }
    });

    it('e o inverso: com só admin.recruitment enforced, analytics passa', async () => {
      const soRecruitment = await subirApp('admin.recruitment');
      try {
        expect(await chamar('GET', '/analytics/dashboard/global', U.recrutamento, soRecruitment))
          .toMatchObject({ status: 200, body: { chegou: 'getGlobalMetrics' } });
        expect((await chamar('GET', '/api/admin/recruitment/blocked-attempts', U.analista, soRecruitment)).status)
          .toBe(403);
      } finally {
        await soRecruitment.fechar();
      }
    });

    it('com NENHUMA das duas enforced, tudo passa — o que torna este PR seguro de mergear', async () => {
      const nenhuma = await subirApp('admin.users');
      try {
        // `recrutamento` não tem `dashboard:read`: com a família fora do enforce, passa mesmo assim.
        expect(await chamar('GET', '/analytics/dashboard/global', U.recrutamento, nenhuma)).toMatchObject({
          status: 200,
          body: { chegou: 'getGlobalMetrics' },
        });
      } finally {
        await nenhuma.fechar();
      }
    });
  });

  it('sem credencial → 401 antes de qualquer decisão de permissão', async () => {
    expect((await chamar('GET', '/analytics/workers', null)).status).toBe(401);
  });
});
