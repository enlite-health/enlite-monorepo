/**
 * Caracterização L3a (scheduler-service) — grupo LINKS SOCIAIS (Short.io) + CORREDOR DE TRANSPORTE (3 rotas; T280 nº 96, 326, 327; card #72, T283).
 *
 *   326 POST /api/admin/vacancies/:id/social-links          327 GET /api/admin/vacancies/:id/social-links-stats
 *   96  POST /api/admin/map/corridor
 *
 * HTTP real contra a API da stack de teste, Postgres real, nenhum mock de dado.
 *
 * Efeitos para fora:
 *   - 326 e 327 chamam o Short.io por `fetch` direto no controller, MAS a base é `SHORT_IO_BASE_URL` (classe E, T280): o contêiner da API aponta
 *     para o STUB local `ShortIoStub` (porta 9915, `SHORT_IO_STUB_PORT` para trocar). O stub guarda só `{ method, path, originalURL, domain }`
 *     (nunca a chave). Prova de 0 chamada real: o `Authorization` é a chave FALSA do compose e todo `POST /links` deste arquivo termina no stub
 *     (`shortIo.createdFor(...)` conta 1) — com o stub desligado a chamada falha rápido (conexão recusada), nunca sai para `api.short.io`.
 *   - 96 chama o Google Directions/Routes (`GoogleTransitDirections`, "sem porta?" = SIM: `new GetTransitCorridorUseCase(pool)` no controller; T287).
 *     Gravado COM A CHAMADA BLOQUEADA: o contêiner não tem `GOOGLE_DIRECTIONS_API_KEY` (sem chave o cliente não chama) e `routes.googleapis.com`
 *     resolve para 127.0.0.1. Só o ramo "sem chave" é alcançável; o ramo "Google respondeu" fica sem teste, de propósito.
 *
 * LISTA (comportamento gravado como está, sem conserto):
 *   - 326/327/96 não têm `untilEnforced`: com o engine ABAC desligado qualquer staff (até `recruiter`) executa; só falta de token dá 401.
 *   - 326: o 502 devolve `details` = o CORPO cru da resposta do Short.io ao cliente.
 *   - 326: a checagem "o link já existe" (409) acontece ANTES de olhar a chave do Short.io e o link antigo em formato string é lido como `{ url }`.
 *   - 327: link legado (string, sem id) nunca é consultado: sai `clicks: 0` sem chamar o Short.io; id que o Short.io não conhece (404) vira `clicks: 0`
 *     (falha silenciosa: não dá para distinguir "0 cliques" de "link sumiu").
 *   - 96: com o país do corpo diferente do país do worker/endereço, ou ponta sem coordenada, a resposta é 200 `sem_cobertura` — nunca 404 (rota não
 *     serve de sonda de existência, por desenho do comentário do use case).
 */
import { Pool } from 'pg';
import { randomUUID } from 'crypto';
import { staffAuth } from './helpers/staffAuth';
import { clienteApi, novoPool, UUID_INEXISTENTE } from './helpers/caracterizacaoL1';
import { ShortIoStub } from '../../src/modules/matching/infrastructure/shortlinks/__tests__/shortIoStub';

const SHORTIO_PORT = Number(process.env.SHORT_IO_STUB_PORT ?? 9915);
const TAG = `crl3a-sl-${Date.now()}`;
/** Caso (case_number) que faz o stub responder 500 — para gravar o 502. */
const CASO_FALHA = 95999;

/** Stub com os dois ramos que o `ShortIoStub` do repo não tem: `GET /links/:id` (cliques) e falha forçada de `POST /links`. */
class ShortIoStubL3a extends ShortIoStub {
  readonly cliques = new Map<string, number>();

  handle(method: string, path: string, body?: Record<string, unknown>): { status: number; body?: unknown } {
    if (method === 'POST' && path === '/links' && String(body?.originalURL ?? '').includes(`caso${CASO_FALHA}-`)) {
      this.calls.push({ method, path, originalURL: String(body?.originalURL), domain: String(body?.domain) });
      return { status: 500, body: { error: 'falha sintetica do stub' } };
    }
    if (method === 'GET' && path.startsWith('/links/')) {
      this.calls.push({ method, path });
      const id = path.slice('/links/'.length);
      return this.cliques.has(id) ? { status: 200, body: { clicks: this.cliques.get(id) } } : { status: 404, body: { error: 'not found' } };
    }
    return super.handle(method, path, body);
  }
}

describe('L3a · links sociais (Short.io) + corredor — 3 rotas (caracterização pela borda)', () => {
  const api = clienteApi();
  const shortIo = new ShortIoStubL3a();
  let fecharStub: () => Promise<void>;
  let pool: Pool;
  let admin: Awaited<ReturnType<typeof staffAuth>>;
  let recruiter: Awaited<ReturnType<typeof staffAuth>>;
  const vagas: string[] = [];
  const pacientes: string[] = [];
  const workers: string[] = [];
  let seq = 0;

  async function semearVaga(opts: { caso?: number | null; links?: unknown; deleted?: boolean } = {}): Promise<{ id: string; caso: number | null; vn: number }> {
    const vn = parseInt((await pool.query<{ vn: string }>("SELECT nextval('job_postings_vacancy_number_seq') AS vn")).rows[0].vn, 10);
    const caso = opts.caso === undefined ? 95000 + vn : opts.caso;
    const id = (
      await pool.query<{ id: string }>(
        `INSERT INTO job_postings (vacancy_number, case_number, title, status, country, social_short_links, deleted_at)
         VALUES ($1, $2, $3, 'SEARCHING', 'AR', $4::jsonb, $5) RETURNING id`,
        [vn, caso, `${TAG} CASO ${vn}`, JSON.stringify(opts.links ?? {}), opts.deleted ? new Date() : null],
      )
    ).rows[0].id;
    vagas.push(id);
    return { id, caso, vn };
  }

  beforeAll(async () => {
    pool = novoPool();
    admin = await staffAuth('crl3a-sl-admin', 'admin');
    recruiter = await staffAuth('crl3a-sl-recruiter', 'recruiter');
    fecharStub = (await shortIo.serve(SHORTIO_PORT)).close;
  });

  afterAll(async () => {
    await fecharStub?.();
    await pool.query(`DELETE FROM job_posting_audit_log WHERE job_posting_id = ANY($1)`, [vagas]);
    await pool.query(`DELETE FROM job_postings WHERE id = ANY($1)`, [vagas]);
    await pool.query(`DELETE FROM worker_service_areas WHERE worker_id = ANY($1)`, [workers]);
    await pool.query(`DELETE FROM workers WHERE id = ANY($1)`, [workers]);
    await pool.query(`DELETE FROM patient_addresses WHERE patient_id = ANY($1)`, [pacientes]);
    await pool.query(`DELETE FROM patients WHERE id = ANY($1)`, [pacientes]);
    await pool.end();
  });

  describe('T280 #326 — POST /api/admin/vacancies/:id/social-links', () => {
    const url = (id: string) => `/api/admin/vacancies/${id}/social-links`;
    const lerLinks = async (id: string) => (await pool.query(`SELECT social_short_links AS l FROM job_postings WHERE id = $1`, [id])).rows[0].l;

    it('401 sem token; o stub não recebe nada', async () => {
      const v = await semearVaga();
      const antes = shortIo.calls.length;
      expect((await api.post(url(v.id), { channel: 'facebook' })).status).toBe(401);
      expect(shortIo.calls.length).toBe(antes);
    });

    it('400 `Invalid request body…` com details.channel para canal ausente ou fora da lista; 0 chamada ao stub', async () => {
      const v = await semearVaga();
      const antes = shortIo.calls.length;
      for (const corpo of [{}, { channel: 'tiktok' }, { channel: 7 }]) {
        const res = await api.post(url(v.id), corpo, { headers: admin.headers });
        expect(res.status).toBe(400);
        expect(res.data.success).toBe(false);
        expect(res.data.error).toContain('Invalid request body');
        expect(res.data.details).toHaveProperty('channel');
      }
      expect(shortIo.calls.length).toBe(antes);
    });

    it('404 `Vacancy not found` (inexistente e apagada); 400 `Vacancy has no case_number`', async () => {
      const inexistente = await api.post(url(UUID_INEXISTENTE), { channel: 'site' }, { headers: admin.headers });
      expect(inexistente.status).toBe(404);
      expect(inexistente.data).toEqual({ success: false, error: 'Vacancy not found' });

      const apagada = await semearVaga({ deleted: true });
      expect((await api.post(url(apagada.id), { channel: 'site' }, { headers: admin.headers })).status).toBe(404);

      const semCaso = await semearVaga({ caso: null });
      const res = await api.post(url(semCaso.id), { channel: 'site' }, { headers: admin.headers });
      expect(res.status).toBe(400);
      expect(res.data).toEqual({ success: false, error: 'Vacancy has no case_number' });
    });

    it('200 { channel, shortURL, social_short_links }: o stub recebe 1 POST /links com a URL da vaga + UTMs; o banco guarda { url, id } e a auditoria ganha 1 linha', async () => {
      const v = await semearVaga();
      const res = await api.post(url(v.id), { channel: 'facebook' }, { headers: admin.headers });
      expect(res.status).toBe(200);
      expect(res.data.success).toBe(true);
      const { shortURL, social_short_links: links, channel } = res.data.data;
      expect(channel).toBe('facebook');
      expect(shortURL).toMatch(/^https:\/\/go\.stub-e2e\.local\/stub\d+$/);
      expect(Object.keys(links)).toEqual(['facebook']);
      expect(links.facebook.url).toBe(shortURL);
      expect(links.facebook.id).toMatch(/^stub-link-\d+$/);

      const chamadas = shortIo.createdFor(`caso${v.caso}-${v.vn}`);
      expect(chamadas).toHaveLength(1); // prova: o POST chegou ao STUB (e só a ele)
      const alvo = new URL(chamadas[0].originalURL!);
      expect(`${alvo.origin}${alvo.pathname}`).toBe(`https://app.enlite.health/vacantes/caso${v.caso}-${v.vn}`);
      expect(Object.fromEntries(alvo.searchParams)).toEqual({ utm_source: 'facebook', utm_medium: 'vacante', utm_campaign: String(v.caso), utm_id: 'recrutamento', utm_term: 'AR' });
      expect(chamadas[0].domain).toBe('go.stub-e2e.local');

      expect(await lerLinks(v.id)).toEqual({ facebook: { url: shortURL, id: links.facebook.id } });
      const aud = (await pool.query(`SELECT event_type, actor_type, actor_label, changes FROM job_posting_audit_log WHERE job_posting_id = $1 AND field_name = 'social_short_links'`, [v.id])).rows;
      expect(aud).toHaveLength(1);
      expect(aud[0]).toMatchObject({ event_type: 'UPDATED', actor_type: 'HUMAN', actor_label: 'admin_panel' });
      expect(aud[0].changes).toEqual({ before: null, after: { channel: 'facebook', shortURL } });
    });

    it('canal `site` usa utm_source=portal_jobs; um segundo canal ACUMULA no mesmo jsonb', async () => {
      const v = await semearVaga();
      await api.post(url(v.id), { channel: 'site' }, { headers: admin.headers });
      const res = await api.post(url(v.id), { channel: 'whatsapp' }, { headers: admin.headers });
      expect(res.status).toBe(200);
      expect(Object.keys(res.data.data.social_short_links).sort()).toEqual(['site', 'whatsapp']);
      const chamadas = shortIo.createdFor(`caso${v.caso}-${v.vn}`);
      expect(chamadas).toHaveLength(2);
      expect(new URL(chamadas[0].originalURL!).searchParams.get('utm_source')).toBe('portal_jobs');
      expect(new URL(chamadas[1].originalURL!).searchParams.get('utm_source')).toBe('whatsapp');
    });

    it('409 `Link for <canal> already exists: <url>` se o canal já tem link (formato string legado também); o stub não é chamado', async () => {
      const v = await semearVaga({ links: { instagram: 'https://go.stub-e2e.local/legado' } });
      const antes = shortIo.calls.length;
      const res = await api.post(url(v.id), { channel: 'instagram' }, { headers: admin.headers });
      expect(res.status).toBe(409);
      expect(res.data).toEqual({ success: false, error: 'Link for instagram already exists: https://go.stub-e2e.local/legado' });
      expect(shortIo.calls.length).toBe(antes);
      expect(await lerLinks(v.id)).toEqual({ instagram: 'https://go.stub-e2e.local/legado' });
    });

    it('502 `Failed to create short link` com `details` = corpo cru do Short.io quando o Short.io falha; nada é gravado', async () => {
      const v = await semearVaga({ caso: CASO_FALHA });
      const res = await api.post(url(v.id), { channel: 'linkedin' }, { headers: admin.headers });
      expect(res.status).toBe(502);
      expect(res.data.success).toBe(false);
      expect(res.data.error).toBe('Failed to create short link');
      expect(res.data.details).toContain('falha sintetica do stub');
      expect(await lerLinks(v.id)).toEqual({});
      expect((await pool.query(`SELECT 1 FROM job_posting_audit_log WHERE job_posting_id = $1 AND field_name = 'social_short_links'`, [v.id])).rowCount).toBe(0);
    });

    it('LISTA: recruiter também gera link (200)', async () => {
      const v = await semearVaga();
      const res = await api.post(url(v.id), { channel: 'linkedin' }, { headers: recruiter.headers });
      expect(res.status).toBe(200);
    });
  });

  describe('T280 #327 — GET /api/admin/vacancies/:id/social-links-stats', () => {
    const url = (id: string) => `/api/admin/vacancies/${id}/social-links-stats`;

    it('401 sem token', async () => {
      const v = await semearVaga();
      expect((await api.get(url(v.id))).status).toBe(401);
    });

    it('404 `Vacancy not found` (inexistente e apagada)', async () => {
      const res = await api.get(url(UUID_INEXISTENTE), { headers: admin.headers });
      expect(res.status).toBe(404);
      expect(res.data).toEqual({ success: false, error: 'Vacancy not found' });
      const apagada = await semearVaga({ deleted: true });
      expect((await api.get(url(apagada.id), { headers: admin.headers })).status).toBe(404);
    });

    it('LISTA: id que não é UUID → 500 `Failed to fetch stats` com `details` = erro de cast do Postgres', async () => {
      const res = await api.get(url('nao-e-uuid'), { headers: admin.headers });
      expect(res.status).toBe(500);
      expect(res.data).toMatchObject({ success: false, error: 'Failed to fetch stats' });
      expect(String(res.data.details)).toContain('uuid');
    });

    it('200 { success, data: {} } para vaga sem links; 0 chamada ao stub', async () => {
      const v = await semearVaga();
      const antes = shortIo.calls.length;
      const res = await api.get(url(v.id), { headers: admin.headers });
      expect(res.status).toBe(200);
      expect(res.data).toEqual({ success: true, data: {} });
      expect(shortIo.calls.length).toBe(antes);
    });

    it('200 { channel: { url, clicks } }: cliques vêm do stub (GET /links/:id); link legado (string) e id desconhecido (404 do Short.io) saem com clicks 0', async () => {
      const idComClique = `${TAG}-id-a`;
      shortIo.cliques.set(idComClique, 7);
      const v = await semearVaga({
        links: {
          facebook: { url: 'https://go.stub-e2e.local/a', id: idComClique },
          instagram: { url: 'https://go.stub-e2e.local/b', id: `${TAG}-id-desconhecido` },
          whatsapp: 'https://go.stub-e2e.local/legado',
        },
      });
      const res = await api.get(url(v.id), { headers: admin.headers });
      expect(res.status).toBe(200);
      expect(res.data).toEqual({
        success: true,
        data: {
          facebook: { url: 'https://go.stub-e2e.local/a', clicks: 7 },
          instagram: { url: 'https://go.stub-e2e.local/b', clicks: 0 },
          whatsapp: { url: 'https://go.stub-e2e.local/legado', clicks: 0 },
        },
      });
      const gets = shortIo.calls.filter((c) => c.method === 'GET' && c.path.includes(TAG));
      expect(gets.map((c) => c.path).sort()).toEqual([`/links/${idComClique}`, `/links/${TAG}-id-desconhecido`]); // o legado não gerou chamada
    });

    it('LISTA: recruiter também lê os cliques (200)', async () => {
      const v = await semearVaga();
      const res = await api.get(url(v.id), { headers: recruiter.headers });
      expect(res.status).toBe(200);
    });
  });

  describe('T280 #96 — POST /api/admin/map/corridor', () => {
    const URL = '/api/admin/map/corridor';

    async function semearPonta(opts: { country?: string; comCoordenada?: boolean } = {}): Promise<{ workerId: string; addressId: string }> {
      const comCoord = opts.comCoordenada ?? true;
      const country = opts.country ?? 'AR';
      const workerId = (
        await pool.query<{ id: string }>(
          `INSERT INTO workers (auth_uid, email, status, country, timezone) VALUES ($1, $2, 'REGISTERED', $3, 'America/Argentina/Buenos_Aires') RETURNING id`,
          [`${TAG}-w-${++seq}`, `${TAG}-w${seq}@e2e.local`, country],
        )
      ).rows[0].id;
      workers.push(workerId);
      await pool.query(`INSERT INTO worker_service_areas (worker_id, latitude, longitude) VALUES ($1, $2, $3)`, [workerId, comCoord ? -34.6037 : null, comCoord ? -58.3816 : null]);
      const pid = randomUUID();
      await pool.query(`INSERT INTO patients (id, clickup_task_id, first_name, last_name, country, status, is_test) VALUES ($1, $2, 'Crl3aPaciente', 'Sintetico', $3, 'ACTIVE', true)`, [pid, `${TAG}-p-${++seq}`, country]);
      pacientes.push(pid);
      const addressId = (
        await pool.query<{ id: string }>(
          `INSERT INTO patient_addresses (patient_id, address_formatted, is_default, source, lat, lng) VALUES ($1, 'Calle Sintetica 20, CABA', true, 'admin_manual', $2, $3) RETURNING id`,
          [pid, comCoord ? -34.5875 : null, comCoord ? -58.4 : null],
        )
      ).rows[0].id;
      return { workerId, addressId };
    }

    it('401 sem token', async () => {
      expect((await api.post(URL, { country: 'AR', workerId: UUID_INEXISTENTE, patientAddressId: UUID_INEXISTENTE })).status).toBe(401);
    });

    it('400 `Invalid corridor request` (com details) para corpo vazio, país fora de AR/BR, id que não é UUID e chave extra (.strict())', async () => {
      const ok = { country: 'AR', workerId: UUID_INEXISTENTE, patientAddressId: UUID_INEXISTENTE };
      for (const corpo of [{}, { ...ok, country: 'UY' }, { ...ok, workerId: 'x' }, { ...ok, extra: 1 }]) {
        const res = await api.post(URL, corpo, { headers: admin.headers });
        expect(res.status).toBe(400);
        expect(res.data).toMatchObject({ success: false, error: 'Invalid corridor request' });
        expect(res.data.details).toBeDefined();
      }
    });

    it('200 `sem_cobertura` (routes [], straightLineMeters null) para worker/endereço inexistentes, de outro país ou sem coordenada — nunca 404', async () => {
      const esperado = { success: true, data: { outcome: 'sem_cobertura', straightLineMeters: null, routes: [] } };
      const inexistente = await api.post(URL, { country: 'AR', workerId: UUID_INEXISTENTE, patientAddressId: UUID_INEXISTENTE }, { headers: admin.headers });
      expect(inexistente.status).toBe(200);
      expect(inexistente.data).toEqual(esperado);

      const par = await semearPonta();
      const outroPais = await api.post(URL, { country: 'BR', workerId: par.workerId, patientAddressId: par.addressId }, { headers: admin.headers });
      expect(outroPais.status).toBe(200);
      expect(outroPais.data).toEqual(esperado);

      const semCoord = await semearPonta({ comCoordenada: false });
      const res = await api.post(URL, { country: 'AR', workerId: semCoord.workerId, patientAddressId: semCoord.addressId }, { headers: admin.headers });
      expect(res.status).toBe(200);
      expect(res.data).toEqual(esperado);
    });

    it('200 com as duas pontas válidas e SEM chave do Google: grava o desfecho real do monólito (`sem_ruta`, rotas vazias, distância em linha reta calculada no banco); 0 chamada ao Google', async () => {
      const par = await semearPonta();
      const res = await api.post(URL, { country: 'AR', workerId: par.workerId, patientAddressId: par.addressId }, { headers: admin.headers });
      expect(res.status).toBe(200);
      expect(res.data.success).toBe(true);
      expect(Object.keys(res.data.data).sort()).toEqual(['outcome', 'routes', 'straightLineMeters']);
      // distância geodésica entre os dois pontos sintéticos (PostGIS), arredondada em metros
      expect(res.data.data.straightLineMeters).toBeGreaterThan(2000);
      expect(res.data.data.straightLineMeters).toBeLessThan(4000);
      // sem chave o Google não é chamado: desfecho `sem_ruta` (distinto de `sem_cobertura`, que é ponta ausente) e nenhuma rota
      expect(res.data.data.outcome).toBe('sem_ruta');
      expect(res.data.data.routes).toEqual([]);
    });

    it('LISTA: recruiter também consulta o corredor (200)', async () => {
      const res = await api.post(URL, { country: 'AR', workerId: UUID_INEXISTENTE, patientAddressId: UUID_INEXISTENTE }, { headers: recruiter.headers });
      expect(res.status).toBe(200);
    });
  });
});
