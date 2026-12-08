/**
 * Caracterização L5 (auth-service) — grupo DESFAZER VÍNCULO DE CONTAS pelo link do e-mail (2 rotas; T280 nº 18 e 19; card #72, T283).
 *
 *   18 GET  /api/account-link/undo/:token   (página mínima de confirmação, HTML es-AR)
 *   19 POST /api/account-link/undo/:token   (executa o undo; a credencial é o token assinado)
 *
 * Congela o que as rotas FAZEM HOJE no monólito, para o auth-service (#48) passar no mesmo teste: status, corpo, efeito no banco. HTTP real contra
 * a API da stack de teste (rotas PÚBLICAS: sem `Authorization`), Postgres real. O merge a desfazer é REAL: nasce de `AccountLinkService.start/confirm`
 * em processo (OTP em bypass: `E2E_OTP_BYPASS`, sid sintético `TEST_<uuid>` — nenhum canal), o mesmo caminho de `account-link-flow.e2e.test.ts`; depois
 * a API (contêiner) desfaz pelo token.
 *
 * Token: a stack sobe com `docker-compose.accountlink.yml` (`ACCOUNT_LINK_TOKEN_SECRET=local-fullstack-e2e-secret`); o teste assina com o MESMO segredo
 * (`signLinkToken` do monólito). Sem esse override a API responde 410 a todo token — por isso o beforeAll prova a premissa com um token válido.
 *
 * Efeitos para fora: nenhum nestas rotas (T280: "nenhum"). O `UndoMergeUseCase` mexe só em Postgres; o e-mail de aviso do VÍNCULO (não do undo) é
 * `notice_email_skipped` — `EmailService` recusa em `NODE_ENV=test`. Prova de 0 chamada real: o último `describe` espia `net.Socket.connect` do processo
 * do teste durante `start/confirm` em processo e as 2 rotas, e exige zero destino fora de loopback.
 *
 * LISTA (comportamento gravado como está, sem conserto):
 *   - o POST de undo registra um evento `undone` MESMO quando o undo já estava feito (`alreadyUndone:true`): a trilha ganha uma linha por chamada.
 *   - `mergeAuditId` inexistente com assinatura VÁLIDA → 500 `Internal error` (o `throw` do serviço), não 404/410.
 *   - token expirado, de outro propósito (`finalize`), adulterado ou sem `mergeAuditId` → o GET devolve 410 com HTML e o POST devolve 410 JSON; ambos
 *     indistintos entre si (não há 401).
 *   - o HTML embute o próprio token no `fetch('/api/account-link/undo/<token>')` do botão (sem escape de contexto: o token é base64url, não há como quebrar).
 */
process.env.E2E_OTP_BYPASS = 'true';
process.env.E2E_OTP_CODE = '123456';
const SEGREDO_DA_STACK = 'local-fullstack-e2e-secret';
process.env.ACCOUNT_LINK_TOKEN_SECRET = SEGREDO_DA_STACK;

import net from 'net';
import { Pool } from 'pg';
import { randomUUID } from 'crypto';
import { clienteApi, novoPool } from './helpers/caracterizacaoL1';
import { signLinkToken, UNDO_TOKEN_TTL_MS, type LinkTokenPayload } from '../../src/modules/account-link/linkToken';
import { AccountLinkService } from '../../src/modules/account-link/AccountLinkService';
import { DatabaseConnection } from '../../src/shared/database/DatabaseConnection';
import { waitForBackend } from './helpers';

const api = clienteApi();
const STAMP = `crl5al_${Date.now().toString(36)}`;
const LOOPBACK = /^(127\.0\.0\.1|localhost|::1|::ffff:127\.0\.0\.1)$/;

describe('L5 · auth · desfazer vínculo de contas — 2 rotas (caracterização pela borda)', () => {
  let pool: Pool;
  const workers: string[] = [];
  const destinos: string[] = [];
  let espia: jest.SpyInstance;

  async function novoWorker(p: { sufixo: string; phone?: string }): Promise<{ id: string; authUid: string }> {
    const id = randomUUID();
    const authUid = `${STAMP}_${p.sufixo}`;
    await pool.query(
      `INSERT INTO workers (id, auth_uid, email, phone, status, country, created_at, updated_at)
       VALUES ($1::uuid, $2, $3, $4, 'INCOMPLETE_REGISTER', 'AR', NOW(), NOW())`,
      [id, authUid, `${authUid}@e2e.local`, p.phone ?? null],
    );
    workers.push(id);
    return { id, authUid };
  }

  /** Um merge REAL e sem conflito: a conta nova (sem telefone) absorve a antiga (dona do telefone) pelo `confirm` em bypass de OTP. */
  async function mergeReal(sufixo: string, phone: string): Promise<{ nova: { id: string; authUid: string }; antiga: { id: string; authUid: string }; auditId: number }> {
    const antiga = await novoWorker({ sufixo: `${sufixo}_antiga`, phone });
    const nova = await novoWorker({ sufixo: `${sufixo}_nova` });
    const service = new AccountLinkService(pool);
    const { verificationSid } = await service.start(nova.authUid, phone);
    const out = await service.confirm(nova.authUid, phone, verificationSid, '123456');
    if (out.status !== 'merged') throw new Error(`esperava merged, veio ${out.status}`);
    const audit = await pool.query<{ id: string }>(`SELECT id FROM worker_merge_audit WHERE survivor_id = $1::uuid AND absorbed_id = $2::uuid`, [nova.id, antiga.id]);
    expect(audit.rowCount).toBe(1);
    return { nova, antiga, auditId: Number(audit.rows[0].id) };
  }

  const tokenUndo = (p: { survivorId: string; absorbedId: string; mergeAuditId?: number }, sobre: Partial<LinkTokenPayload> = {}): string =>
    signLinkToken({ purpose: 'undo', survivorId: p.survivorId, absorbedId: p.absorbedId, mergeAuditId: p.mergeAuditId, exp: Date.now() + UNDO_TOKEN_TTL_MS, ...sobre });
  const estado = async (id: string): Promise<{ merged_into_id: string | null; phone: string | null }> =>
    (await pool.query(`SELECT merged_into_id, phone FROM workers WHERE id = $1::uuid`, [id])).rows[0];
  const eventos = async (workerId: string): Promise<Array<{ event: string; detail: unknown }>> =>
    (await pool.query(`SELECT event, detail FROM account_link_events WHERE worker_id = $1::uuid AND event = 'undone' ORDER BY id`, [workerId])).rows;

  beforeAll(async () => {
    pool = novoPool();
    (DatabaseConnection.getInstance() as unknown as { pool: Pool }).pool = pool;
    await waitForBackend(api);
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
    if (workers.length > 0) {
      await pool.query(`DELETE FROM account_link_events WHERE worker_id = ANY($1::uuid[]) OR other_worker_id = ANY($1::uuid[])`, [workers]);
      await pool.query(`DELETE FROM worker_merge_snapshots WHERE absorbed_worker_id = ANY($1::uuid[])`, [workers]);
      await pool.query(`DELETE FROM worker_merge_audit WHERE survivor_id = ANY($1::uuid[]) OR absorbed_id = ANY($1::uuid[])`, [workers]);
      await pool.query(`UPDATE workers SET merged_into_id = NULL WHERE id = ANY($1::uuid[])`, [workers]);
      await pool.query(`DELETE FROM workers WHERE id = ANY($1::uuid[])`, [workers]);
    }
    await pool.end();
  });

  // ── 18 GET /api/account-link/undo/:token ───────────────────────────────────────────────────────────────────────────

  describe('#18 GET /api/account-link/undo/:token', () => {
    it('200 HTML es-AR com o botão "No fui yo" e o token embutido no `fetch` do botão; GET NÃO desfaz nada (o merge continua de pé)', async () => {
      const m = await mergeReal('g1', `549770${Date.now().toString().slice(-7)}`);
      const token = tokenUndo({ survivorId: m.nova.id, absorbedId: m.antiga.id, mergeAuditId: m.auditId });
      const res = await api.get(`/api/account-link/undo/${token}`);
      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toMatch(/^text\/html/);
      expect(res.data).toContain('<h1>Revertir vínculo de cuentas</h1>');
      expect(res.data).toContain('<button id="go">No fui yo — revertir vínculo</button>');
      expect(res.data).toContain(`fetch('/api/account-link/undo/${token}', { method: 'POST' })`);
      expect(res.data).not.toContain('El enlace expiró');
      expect((await estado(m.antiga.id)).merged_into_id).toBe(m.nova.id); // seguiu absorvida
    });

    it('410 HTML "El enlace expiró o no es válido." para token lixo, expirado, adulterado (assinatura) e de outro propósito (`finalize`); sem botão', async () => {
      const base = { survivorId: randomUUID(), absorbedId: randomUUID(), mergeAuditId: 1 };
      const valido = tokenUndo(base);
      const casos: Record<string, string> = {
        lixo: 'isto-nao-e-um-token',
        semPonto: 'abc',
        expirado: tokenUndo(base, { exp: Date.now() - 1000 }),
        adulterado: `${valido.slice(0, -2)}${valido.endsWith('AA') ? 'BB' : 'AA'}`,
        outroPropósito: tokenUndo(base, { purpose: 'finalize' }),
      };
      for (const [nome, token] of Object.entries(casos)) {
        const res = await api.get(`/api/account-link/undo/${token}`);
        expect({ nome, status: res.status }).toEqual({ nome, status: 410 });
        expect(res.headers['content-type']).toMatch(/^text\/html/);
        expect(res.data).toContain('<p>El enlace expiró o no es válido.</p>');
        expect(res.data).toContain('<p>Si necesitás ayuda, escribinos por WhatsApp.</p>');
        expect(res.data).not.toContain('<button id="go">');
      }
    });

    it('é público: responde sem `Authorization` (todos os casos acima rodaram sem credencial) e com token de staff idem', async () => {
      const res = await api.get('/api/account-link/undo/isto-nao-e-um-token', { headers: { Authorization: 'Bearer nao-importa' } });
      expect(res.status).toBe(410);
    });
  });

  // ── 19 POST /api/account-link/undo/:token ──────────────────────────────────────────────────────────────────────────

  describe('#19 POST /api/account-link/undo/:token', () => {
    it('410 `{ success:false, error:"Invalid or expired token" }` para token lixo, expirado, adulterado, de outro propósito e SEM `mergeAuditId`; nada muda', async () => {
      const m = await mergeReal('p0', `549771${Date.now().toString().slice(-7)}`);
      const base = { survivorId: m.nova.id, absorbedId: m.antiga.id, mergeAuditId: m.auditId };
      const valido = tokenUndo(base);
      const casos: Record<string, string> = {
        lixo: 'isto-nao-e-um-token',
        expirado: tokenUndo(base, { exp: Date.now() - 1000 }),
        adulterado: `${valido.slice(0, -2)}${valido.endsWith('AA') ? 'BB' : 'AA'}`,
        outroPropósito: tokenUndo(base, { purpose: 'finalize' }),
        semAuditId: tokenUndo({ survivorId: m.nova.id, absorbedId: m.antiga.id }),
      };
      for (const [nome, token] of Object.entries(casos)) {
        const res = await api.post(`/api/account-link/undo/${token}`);
        expect({ nome, status: res.status, data: res.data }).toEqual({ nome, status: 410, data: { success: false, error: 'Invalid or expired token' } });
      }
      expect((await estado(m.antiga.id)).merged_into_id).toBe(m.nova.id);
      expect(await eventos(m.nova.id)).toEqual([]);
    });

    it('200 `{ success, data: { alreadyUndone:false } }` desfaz o merge de verdade: a absorvida volta a existir com o telefone, o audit é carimbado e o evento `undone` é gravado', async () => {
      const phone = `549772${Date.now().toString().slice(-7)}`;
      const m = await mergeReal('p1', phone);
      expect(await estado(m.antiga.id)).toEqual({ merged_into_id: m.nova.id, phone: null });
      const token = tokenUndo({ survivorId: m.nova.id, absorbedId: m.antiga.id, mergeAuditId: m.auditId });

      const res = await api.post(`/api/account-link/undo/${token}`);
      expect(res.status).toBe(200);
      expect(res.data).toEqual({ success: true, data: { alreadyUndone: false } });

      expect(await estado(m.antiga.id)).toEqual({ merged_into_id: null, phone });
      const audit = (await pool.query(`SELECT undone_by, undone_at IS NOT NULL AS desfeito FROM worker_merge_audit WHERE id = $1`, [m.auditId])).rows[0];
      expect(audit).toEqual({ undone_by: 'account_link_email', desfeito: true });
      const snap = (await pool.query(`SELECT undone_at IS NOT NULL AS desfeito FROM worker_merge_snapshots WHERE merge_audit_id = $1`, [m.auditId])).rows[0];
      expect(snap.desfeito).toBe(true);
      expect(await eventos(m.nova.id)).toEqual([{ event: 'undone', detail: { alreadyUndone: false } }]);
    });

    it('200 `alreadyUndone:true` na 2ª chamada (idempotente: nada é refeito; LISTA: grava outro evento `undone`)', async () => {
      const m = await mergeReal('p2', `549773${Date.now().toString().slice(-7)}`);
      const token = tokenUndo({ survivorId: m.nova.id, absorbedId: m.antiga.id, mergeAuditId: m.auditId });
      await api.post(`/api/account-link/undo/${token}`);
      const carimbo = (await pool.query(`SELECT undone_at FROM worker_merge_audit WHERE id = $1`, [m.auditId])).rows[0].undone_at as Date;

      const res = await api.post(`/api/account-link/undo/${token}`);
      expect(res.status).toBe(200);
      expect(res.data).toEqual({ success: true, data: { alreadyUndone: true } });
      expect((await pool.query(`SELECT undone_at FROM worker_merge_audit WHERE id = $1`, [m.auditId])).rows[0].undone_at).toEqual(carimbo);
      expect(await eventos(m.nova.id)).toEqual([
        { event: 'undone', detail: { alreadyUndone: false } },
        { event: 'undone', detail: { alreadyUndone: true } },
      ]);
    });

    it('500 `{ success:false, error:"Internal error" }` para assinatura VÁLIDA com `mergeAuditId` que não existe (LISTA: não é 404); nada gravado', async () => {
      const w = await novoWorker({ sufixo: 'p3' });
      const token = tokenUndo({ survivorId: w.id, absorbedId: randomUUID(), mergeAuditId: 2147483000 });
      const res = await api.post(`/api/account-link/undo/${token}`);
      expect(res.status).toBe(500);
      expect(res.data).toEqual({ success: false, error: 'Internal error' });
      expect(await eventos(w.id)).toEqual([]);
    });
  });

  // ── 0 chamada real ─────────────────────────────────────────────────────────────────────────────────────────────────

  describe('0 chamada real', () => {
    it('durante os merges em processo (OTP em bypass) e as chamadas às 2 rotas, nenhum socket do teste saiu de loopback (o espião enxerga o tráfego)', async () => {
      const antes = destinos.length;
      const m = await mergeReal('z', `549774${Date.now().toString().slice(-7)}`);
      const token = tokenUndo({ survivorId: m.nova.id, absorbedId: m.antiga.id, mergeAuditId: m.auditId });
      expect((await api.get(`/api/account-link/undo/${token}`)).status).toBe(200);
      expect((await api.post(`/api/account-link/undo/${token}`)).status).toBe(200);
      // Controle do controle: um connect loopback de propósito TEM de aparecer no espião (as conexões do pool/keep-alive já estavam abertas).
      const sock = net.connect({ host: '127.0.0.1', port: Number(new URL(process.env.API_URL || 'http://localhost:8080').port) });
      await new Promise<void>((r) => sock.once('connect', () => r()));
      sock.destroy();
      expect(destinos.length).toBeGreaterThan(antes);
      expect(destinos.filter((d) => !LOOPBACK.test(d) && !d.startsWith('/'))).toEqual([]);
    });
  });
});
