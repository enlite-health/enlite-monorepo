/**
 * Caracterização L6 (permission-service) — catálogo publicado e simulação de grupo (3 rotas; T280 nº 1, 497, 499; card #72, T283).
 *
 *   1   GET    /.well-known/permissions        (catálogo de células DESTE serviço, guard interno)
 *   497 DELETE /v1/me/simulation               (encerra a simulação de grupo do ator)
 *   499 GET    /v1/me/simulation/groups        (grupos que o Master pode simular)
 *
 * As outras 2 rotas do lote já estão cobertas com status + corpo em `permission-panel-read-api.test.ts`, describe "GET /api/admin/permission-groups —
 * os grupos e os dois eixos": nº 246 `GET /api/admin/permission-groups` (200 com `groups[]`/células/países/`memberCount`, 403, 400 de id malformado) e
 * nº 254 `GET /api/admin/permission-groups/:id/members` (200 `members[]` com e-mail/status e 404 de grupo inexistente). Sobre 497/499 o
 * `me-simulation-route.e2e.test.ts` cobre o 403 `not_master_member` de ambas e o 204 do DELETE do Master; aqui entra o que ele NÃO congela: o 200 e
 * o corpo da lista de grupos, o efeito do DELETE no banco, o DELETE fora do Master, o isolamento entre atores e 401/403 de autenticação.
 *
 * Congela o que as rotas FAZEM HOJE no monólito, para o permission-service (#49) passar no mesmo teste: status, corpo completo, efeito no banco.
 * HTTP real contra a API da stack de teste (token mock de staff com país AR, engine ABAC desligado como no CI), Postgres real. A filiação ao Acesso
 * Master é REAL (`iam.user_groups` no grupo `a0000000-…-0001`), exigida por `iam.is_master_member`.
 *
 * Efeitos para fora: nenhum (T280: "nenhum" nas 3 rotas; só Postgres). Prova de 0 chamada real: o espião de `net.Socket.connect` do processo do teste
 * (HTTP para a API e Postgres) não vê destino fora de loopback; a API está sem rota de saída pelo `extra_hosts` da stack.
 *
 * LISTA (comportamento gravado como está, sem conserto):
 *   - `DELETE /v1/me/simulation` NÃO exige ser do Master: staff comum recebe 204 (no-op) — só `GET .../groups` e `POST /v1/me/simulation` barram com 403.
 *   - `GET /v1/me/simulation/groups` devolve um ARRAY puro `[{ id, name }]` (sem envelope `{ success }`), ordenado por nome sem diferenciar caixa, SEM o
 *     Acesso Master e SEM grupo arquivado; mas COM os grupos de sistema (Super Admin, Recrutador…) e o grupo-padrão de país dos e2e.
 *   - `/.well-known/permissions` lista as células DEPRECADAS também (`deprecated:true`); quem consome precisa filtrar.
 *   - o 403 do catálogo é `{ error: 'Forbidden' }` (sem `success`), igual para segredo errado, sem segredo e token de admin.
 */
import net from 'net';
import { Pool } from 'pg';
import { clienteApi, headersInternos, novoPool, UUID_RE } from './helpers/caracterizacaoL1';
import { semearUsuarioStaff, TENANT_L5 } from './helpers/caracterizacaoL5';
import { staffAuth, type StaffAuth } from './helpers/staffAuth';
import { waitForBackend } from './helpers';

const api = clienteApi();
const MASTER_ID = 'a0000000-0000-0000-0000-000000000001';
const U = { master: 'crl5-pm-master', outroMaster: 'crl5-pm-master2', staff: 'crl5-pm-staff' };
const GRUPOS = { b: 'CRL5 PM Grupo B', a: 'CRL5 PM Grupo A', arquivado: 'CRL5 PM Grupo Arquivado' };
const tokenWorker = {
  headers: { Authorization: 'Bearer mock_' + Buffer.from(JSON.stringify({ uid: 'crl5-pm-worker', email: 'crl5-pm-worker@e2e.local', role: 'worker' })).toString('base64') },
};
const LOOPBACK = /^(127\.0\.0\.1|localhost|::1|::ffff:127\.0\.0\.1)$/;

describe('L6 · permission · catálogo publicado e simulação de grupo — 3 rotas (caracterização pela borda)', () => {
  let pool: Pool;
  let master: StaffAuth;
  let outroMaster: StaffAuth;
  let staff: StaffAuth;
  let grupoA = '';
  let grupoB = '';
  let grupoArquivado = '';
  const destinos: string[] = [];
  let espia: jest.SpyInstance;

  const simulacoes = async (uid: string): Promise<Array<{ aberta: boolean }>> =>
    (await pool.query(`SELECT ended_at IS NULL AS aberta FROM iam.group_simulations WHERE user_id = $1 ORDER BY started_at, id`, [uid])).rows;

  async function limpar(): Promise<void> {
    const uids = Object.values(U);
    await pool.query(`DELETE FROM iam.permission_audit_log WHERE user_id = ANY($1)`, [uids]);
    await pool.query(`DELETE FROM iam.group_simulations WHERE user_id = ANY($1)`, [uids]);
    await pool.query(`DELETE FROM iam.user_groups WHERE user_id = ANY($1)`, [uids]);
    await pool.query(`DELETE FROM iam.permission_groups WHERE tenant_id = $1 AND name = ANY($2)`, [TENANT_L5, Object.values(GRUPOS)]);
    await pool.query(`DELETE FROM users WHERE firebase_uid = ANY($1)`, [uids]);
  }

  beforeAll(async () => {
    pool = novoPool();
    await waitForBackend(api);
    await limpar();
    master = await staffAuth(U.master, 'admin', 'AR');
    outroMaster = await staffAuth(U.outroMaster, 'admin', 'AR');
    staff = await staffAuth(U.staff, 'admin', 'AR');
    for (const uid of [U.master, U.outroMaster, U.staff]) await semearUsuarioStaff(pool, uid, { role: 'admin' });
    for (const uid of [U.master, U.outroMaster]) {
      await pool.query(`INSERT INTO iam.user_groups (user_id, group_id, tenant_id) VALUES ($1, $2, $3)`, [uid, MASTER_ID, TENANT_L5]);
    }
    // B antes de A de propósito: a ordem de resposta é por NOME, não por criação.
    grupoB = (await pool.query(`INSERT INTO iam.permission_groups (tenant_id, name, description) VALUES ($1, $2, 'crl5') RETURNING id`, [TENANT_L5, GRUPOS.b])).rows[0].id;
    grupoA = (await pool.query(`INSERT INTO iam.permission_groups (tenant_id, name, description) VALUES ($1, $2, 'crl5') RETURNING id`, [TENANT_L5, GRUPOS.a])).rows[0].id;
    grupoArquivado = (await pool.query(`INSERT INTO iam.permission_groups (tenant_id, name, description, archived_at) VALUES ($1, $2, 'crl5', now()) RETURNING id`, [TENANT_L5, GRUPOS.arquivado])).rows[0].id;

    const original = net.Socket.prototype.connect;
    espia = jest.spyOn(net.Socket.prototype, 'connect').mockImplementation(function (this: net.Socket, ...args: unknown[]) {
      const primeiro = Array.isArray(args[0]) ? args[0][0] : args[0];
      const alvo = primeiro as { host?: string; path?: string } | number | string;
      destinos.push(typeof alvo === 'object' && alvo !== null ? (alvo.host ?? alvo.path ?? 'localhost') : String(args[1] ?? 'localhost'));
      return (original as (...a: unknown[]) => net.Socket).apply(this, args);
    } as never);
  });
  afterAll(async () => {
    espia.mockRestore();
    await limpar();
    await pool.end();
  });

  // ── 1 GET /.well-known/permissions ─────────────────────────────────────────────────────────────────────────────────

  describe('#1 GET /.well-known/permissions', () => {
    it('200 `{ service, permissions[] }` com o segredo interno: cada item tem exatamente key/resource/action/category/ownerService/deprecated e `key = resource:action`', async () => {
      const res = await api.get('/.well-known/permissions', { headers: headersInternos });
      expect(res.status).toBe(200);
      expect(Object.keys(res.data).sort()).toEqual(['permissions', 'service']);
      expect(res.data.service).toBe('worker-functions');
      const itens = res.data.permissions as Array<Record<string, unknown>>;
      expect(itens.length).toBeGreaterThan(50);
      for (const i of itens) {
        expect(Object.keys(i).sort()).toEqual(['action', 'category', 'deprecated', 'key', 'ownerService', 'resource']);
        expect(i.key).toBe(`${i.resource}:${i.action}`);
        expect(typeof i.category).toBe('string');
        expect(typeof i.ownerService).toBe('string');
        expect(typeof i.deprecated).toBe('boolean');
      }
      expect(itens.find((i) => i.key === 'worker:read')).toEqual({
        key: 'worker:read', resource: 'worker', action: 'read', category: expect.any(String), ownerService: 'worker-functions', deprecated: false,
      });
      expect(new Set(itens.map((i) => i.key)).size).toBe(itens.length); // sem chave repetida
    });

    it('o conjunto de chaves é o do banco (`iam.permissions`), INCLUINDO as deprecadas (LISTA: quem consome tem de filtrar `deprecated`)', async () => {
      const res = await api.get('/.well-known/permissions', { headers: headersInternos });
      const doBanco = (await pool.query<{ k: string; dep: boolean }>(`SELECT resource || ':' || action AS k, (deprecated_at IS NOT NULL) AS dep FROM iam.permissions`)).rows;
      const itens = res.data.permissions as Array<{ key: string; deprecated: boolean }>;
      expect(itens.map((i) => i.key).sort()).toEqual(doBanco.map((r) => r.k).sort());
      expect(itens.filter((i) => i.deprecated).map((i) => i.key).sort()).toEqual(doBanco.filter((r) => r.dep).map((r) => r.k).sort());
    });

    it('403 `{ error: "Forbidden" }` (sem `success`) sem credencial, com segredo errado e com token de admin — o catálogo não sai', async () => {
      const casos: Array<Record<string, unknown>> = [
        {},
        { headers: { 'X-Internal-Secret': 'segredo-errado' } },
        { headers: { 'X-Internal-Secret': '' } },
        master,
        tokenWorker,
      ];
      for (const cfg of casos) {
        const res = await api.get('/.well-known/permissions', cfg);
        expect({ status: res.status, data: res.data }).toEqual({ status: 403, data: { error: 'Forbidden' } });
      }
    });
  });

  // ── 499 GET /v1/me/simulation/groups ───────────────────────────────────────────────────────────────────────────────

  describe('#499 GET /v1/me/simulation/groups', () => {
    it('200 array puro `[{ id, name }]` para o Master: tem os grupos vivos, em ordem de nome (A antes de B), sem o Acesso Master e sem o arquivado', async () => {
      const res = await api.get('/v1/me/simulation/groups', master);
      expect(res.status).toBe(200);
      expect(Array.isArray(res.data)).toBe(true);
      const lista = res.data as Array<{ id: string; name: string }>;
      for (const g of lista) {
        expect(Object.keys(g).sort()).toEqual(['id', 'name']);
        expect(g.id).toMatch(UUID_RE);
      }
      const ids = lista.map((g) => g.id);
      expect(ids).toContain(grupoA);
      expect(ids).toContain(grupoB);
      expect(ids).not.toContain(grupoArquivado);
      expect(ids).not.toContain(MASTER_ID);
      expect(ids.indexOf(grupoA)).toBeLessThan(ids.indexOf(grupoB));
      // O mesmo conjunto que o banco entende como "simulável": vivo (não arquivado) e diferente do Master, do tenant.
      const doBanco = (await pool.query<{ id: string }>(
        `SELECT id FROM iam.permission_groups WHERE tenant_id = $1 AND archived_at IS NULL AND id <> $2`, [TENANT_L5, MASTER_ID])).rows.map((r) => r.id);
      expect([...ids].sort()).toEqual([...doBanco].sort());
    });

    it('a lista é a mesma para qualquer membro do Master (não depende de quem pergunta)', async () => {
      const a = await api.get('/v1/me/simulation/groups', master);
      const b = await api.get('/v1/me/simulation/groups', outroMaster);
      expect(b.status).toBe(200);
      expect(b.data).toEqual(a.data);
    });

    it('403 `{ code: "not_master_member" }` para staff fora do Master; 403 `Staff access required` para prestador; 401 sem token', async () => {
      const comum = await api.get('/v1/me/simulation/groups', staff);
      expect([comum.status, comum.data]).toEqual([403, { code: 'not_master_member' }]);
      const wk = await api.get('/v1/me/simulation/groups', tokenWorker);
      expect([wk.status, wk.data]).toEqual([403, { success: false, error: 'Staff access required' }]);
      const sem = await api.get('/v1/me/simulation/groups');
      expect([sem.status, sem.data]).toEqual([401, { success: false, error: 'Authorization header required' }]);
    });
  });

  // ── 497 DELETE /v1/me/simulation ───────────────────────────────────────────────────────────────────────────────────

  describe('#497 DELETE /v1/me/simulation', () => {
    it('204 sem corpo e a simulação ABERTA do ator vira encerrada no banco (`ended_at` preenchido); a de OUTRO ator continua aberta', async () => {
      const m1 = await api.post('/v1/me/simulation', { groupId: grupoA }, master);
      const m2 = await api.post('/v1/me/simulation', { groupId: grupoB }, outroMaster);
      expect([m1.status, m2.status]).toEqual([201, 201]);
      expect(await simulacoes(U.master)).toEqual([{ aberta: true }]);

      const res = await api.delete('/v1/me/simulation', master);
      expect(res.status).toBe(204);
      expect(res.data).toBe('');
      expect(await simulacoes(U.master)).toEqual([{ aberta: false }]);
      expect(await simulacoes(U.outroMaster)).toEqual([{ aberta: true }]);

      // Idempotente: sem simulação aberta, outro 204 e nada muda.
      const outra = await api.delete('/v1/me/simulation', master);
      expect([outra.status, outra.data]).toEqual([204, '']);
      expect(await simulacoes(U.master)).toEqual([{ aberta: false }]);
      await api.delete('/v1/me/simulation', outroMaster);
    });

    it('LISTA: staff FORA do Master também recebe 204 (no-op; o DELETE não checa filiação) e nada é criado', async () => {
      const res = await api.delete('/v1/me/simulation', staff);
      expect([res.status, res.data]).toEqual([204, '']);
      expect(await simulacoes(U.staff)).toEqual([]);
    });

    it('403 `Staff access required` para prestador e 401 sem token — a simulação aberta do Master não é tocada', async () => {
      await api.post('/v1/me/simulation', { groupId: grupoB }, master);
      const wk = await api.delete('/v1/me/simulation', tokenWorker);
      expect([wk.status, wk.data]).toEqual([403, { success: false, error: 'Staff access required' }]);
      const sem = await api.delete('/v1/me/simulation');
      expect([sem.status, sem.data]).toEqual([401, { success: false, error: 'Authorization header required' }]);
      expect(await simulacoes(U.master)).toEqual([{ aberta: false }, { aberta: true }]);
      await api.delete('/v1/me/simulation', master);
    });
  });

  // ── 0 chamada real ─────────────────────────────────────────────────────────────────────────────────────────────────

  describe('0 chamada real', () => {
    it('as chamadas deste arquivo não abriram socket fora de loopback (controle do controle: um connect loopback de propósito aparece no espião)', async () => {
      const antes = destinos.length;
      const sock = net.connect({ host: '127.0.0.1', port: Number(new URL(process.env.API_URL || 'http://localhost:8080').port) });
      await new Promise<void>((r) => sock.once('connect', () => r()));
      sock.destroy();
      expect(destinos.length).toBeGreaterThan(antes);
      expect(destinos.filter((d) => !LOOPBACK.test(d) && !d.startsWith('/'))).toEqual([]);
    });
  });
});
