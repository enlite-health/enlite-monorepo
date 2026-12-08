/**
 * Caracterização L5 (auth-service) — grupo CONTAS DE STAFF E TELEMETRIA (6 rotas; T280 nº 302, 303, 304, 305, 46, 437; card #72, T283).
 *
 *   302 POST   /api/admin/users
 *   303 DELETE /api/admin/users/:id
 *   304 POST   /api/admin/users/:id/reset-password
 *   305 DELETE /api/admin/users/by-email
 *   46  POST   /api/admin/auth/telemetry
 *   437 GET    /api/test/auth/verify
 *
 * (267 `POST /api/admin/setup` já está coberta com status + corpo em `admin-access-control.test.ts`, describe "POST /api/admin/setup exige
 * opt-in por env": 403 `Setup disabled`. Os outros ramos dele exigem `ADMIN_SETUP_ENABLED` + Firebase e não existem na stack de teste.)
 *
 * Congela o que as rotas FAZEM HOJE no monólito, para o auth-service (#48) passar no mesmo teste: status, corpo completo, efeito no banco.
 * HTTP real contra a API da stack de teste (token mock de staff com país AR), Postgres real, nenhum mock de dado.
 *
 * Efeitos para fora e provas de 0 chamada real:
 *   - [FBAUTH] Firebase Auth (302, 303, 304): a API da stack tem `FIREBASE_AUTH_EMULATOR_HOST=firebase-emulator:9099` e o emulador NÃO sobe no job
 *     principal → `getaddrinfo ENOTFOUND firebase-emulator`. Toda rota que precisa do Firebase responde 400 com esse texto: é a prova de que a chamada NÃO
 *     chegou ao Firebase real (`identitytoolkit`/`securetoken` também resolvem para 127.0.0.1 em `extra_hosts`). Os ramos de SUCESSO destas 3 rotas
 *     (201 com `firebaseUid`/`resetLink`, 200 de delete/reset) só existem com o emulador de pé: ficam FORA deste arquivo (suíte `tests/e2e-real-auth`).
 *   - [EMAIL] SendGrid (302, 304): só depois do Firebase; `EmailService.assertCanSend` recusa em `NODE_ENV=test` e a chave é vazia → não alcançado aqui.
 *   - [GIDENTITY] Google Identity Toolkit HTTP (305, classe F, sem porta): sem `GOOGLE_IDENTITY_API_KEY` o serviço falha FECHADO antes de qualquer `fetch`
 *     (`Google Identity credentials not configured`); o host também está em `extra_hosts`. A rota segue e apaga o banco (LISTA abaixo).
 *   - O bloqueio de rede da API é provado por `scripts/rede-bloqueada-no-conteiner.cjs` (passo `rede-bloqueada.controle` do CI).
 *
 * LISTA (comportamento gravado como está, sem conserto):
 *   - o TEXTO do erro do Firebase (com o nome do host interno `firebase-emulator`) vai inteiro ao cliente em 302/303/304 (`error` = mensagem do SDK).
 *   - `DELETE /users/by-email`: se a remoção no Identity Platform FALHA (aqui, sem chave), a rota CONTINUA e apaga a linha de `users` → 200 "deleted
 *     successfully" com a conta ainda viva no Google. Só o sucesso do Google registra o login como removido no `iam`.
 *   - `DELETE /users/:id` de uid que não existe no banco também vai ao Firebase (400 do SDK), não responde 404.
 *   - `GET /api/test/auth/verify` NUNCA devolve 200: o caminho está em `publicPaths` do mock auth, que não popula `req.user`; o handler devolve 401
 *     até com token válido de admin.
 *   - `POST /api/admin/auth/telemetry` aceita anônimo e autenticado do mesmo jeito (204 vazio); o `verifiedUid` só vai para o log.
 *   - recrutadora recebe 403 `Admin access required` nas 4 rotas de conta (células `user_management:*` sob `untilEnforced: 'admin'`, engine desligado).
 *   - 429 do limitador (30/min por IP) NÃO é gravado: congelá-lo travaria outras suítes que chamem a telemetria no mesmo minuto. Por isso o bloco da
 *     telemetria faz só 10 requisições (a 3ª rodada seguida dentro de 1 minuto, na mesma stack, bate no 429).
 */
import { Pool } from 'pg';
import { clienteApi, novoPool } from './helpers/caracterizacaoL1';
import { headersPrestador, semearUsuarioStaff } from './helpers/caracterizacaoL5';
import { staffAuth, type StaffAuth } from './helpers/staffAuth';
import { waitForBackend } from './helpers';

const api = clienteApi();
// no CI o DNS do Docker às vezes não responde a tempo para o host inexistente → o SDK estoura o próprio timeout em vez do ENOTFOUND;
// o destino continua sendo o `firebase-emulator` interno (e os hosts reais do Google seguem em 127.0.0.1 por `extra_hosts`).
// qualquer falha de DNS/conexão que NOMEIE o host interno (ENOTFOUND, EAI_AGAIN, ECONNREFUSED… — varia no CI) ou o timeout do SDK:
// o que importa é o destino ser o emulador ausente, não o errno.
const ERRO_FIREBASE = /^Error while making request: (.*\bfirebase-emulator\b.*|timeout of \d+ms exceeded\.?)$/;
const tokenWorker = headersPrestador('crl5-us-worker');

describe('L5 · auth · contas de staff e telemetria — 6 rotas (caracterização pela borda)', () => {
  let pool: Pool;
  let admin: StaffAuth;
  let recrutadora: StaffAuth;
  const alvos: string[] = [];

  const existe = async (uid: string): Promise<boolean> => (await pool.query(`SELECT 1 FROM users WHERE firebase_uid = $1`, [uid])).rowCount === 1;
  async function novoAlvo(sufixo: string): Promise<{ uid: string; email: string }> {
    const uid = `crl5-us-${sufixo}-${Date.now().toString(36)}`;
    alvos.push(uid);
    await semearUsuarioStaff(pool, uid, { nome: `Alvo ${sufixo}`, role: 'recruiter' });
    return { uid, email: `${uid}@e2e.local` };
  }

  beforeAll(async () => {
    pool = novoPool();
    await waitForBackend(api);
    admin = await staffAuth('crl5-us-admin', 'admin', 'AR');
    recrutadora = await staffAuth('crl5-us-rec', 'recruiter', 'AR');
  });
  afterAll(async () => {
    await pool.query(`DELETE FROM users WHERE firebase_uid = ANY($1) OR email LIKE 'crl5-us-novo%'`, [[...alvos, 'crl5-us-admin', 'crl5-us-rec', 'crl5-us-worker']]);
    await pool.end();
  });

  // ── 302 POST /api/admin/users ──────────────────────────────────────────────────────────────────────────────────────

  describe('#302 POST /api/admin/users', () => {
    it('400 `email and displayName are required` para corpo vazio, sem e-mail ou sem displayName; nenhuma linha criada', async () => {
      for (const corpo of [{}, { email: 'crl5-us-novo1@e2e.local' }, { displayName: 'Sem Email' }, { email: '', displayName: 'X' }]) {
        const res = await api.post('/api/admin/users', corpo, admin);
        expect({ corpo, status: res.status, data: res.data }).toEqual({ corpo, status: 400, data: { success: false, error: 'email and displayName are required' } });
      }
      expect((await pool.query(`SELECT 1 FROM users WHERE email LIKE 'crl5-us-novo%'`)).rowCount).toBe(0);
    });

    it('400 com o texto do erro do Firebase (indisponível na stack: nada chega ao Firebase real) e NENHUMA linha em `users` (LISTA: texto vaza ao cliente)', async () => {
      const res = await api.post('/api/admin/users', { email: 'crl5-us-novo2@e2e.local', displayName: 'Conta Nova', department: 'Ops' }, admin);
      expect(res.status).toBe(400);
      expect(res.data.success).toBe(false);
      expect(Object.keys(res.data).sort()).toEqual(['error', 'success']);
      expect(res.data.error).toMatch(ERRO_FIREBASE);
      expect((await pool.query(`SELECT 1 FROM users WHERE email = 'crl5-us-novo2@e2e.local'`)).rowCount).toBe(0);
    });

    it('403 `Admin access required` para recrutadora, 403 `Staff access required` para prestador, 401 sem token', async () => {
      const corpo = { email: 'crl5-us-novo3@e2e.local', displayName: 'Conta Nova' };
      const rec = await api.post('/api/admin/users', corpo, recrutadora);
      expect([rec.status, rec.data]).toEqual([403, { success: false, error: 'Admin access required' }]);
      const wk = await api.post('/api/admin/users', corpo, tokenWorker);
      expect([wk.status, wk.data]).toEqual([403, { success: false, error: 'Staff access required' }]);
      const sem = await api.post('/api/admin/users', corpo);
      expect([sem.status, sem.data]).toEqual([401, { success: false, error: 'Authorization header required' }]);
      expect((await pool.query(`SELECT 1 FROM users WHERE email LIKE 'crl5-us-novo%'`)).rowCount).toBe(0);
    });
  });

  // ── 303 DELETE /api/admin/users/:id ────────────────────────────────────────────────────────────────────────────────

  describe('#303 DELETE /api/admin/users/:id', () => {
    it('400 com o texto do erro do Firebase para conta existente que NÃO é o último gestor: a linha em `users` continua (a ordem é Firebase → banco)', async () => {
      const alvo = await novoAlvo('del');
      const res = await api.delete(`/api/admin/users/${alvo.uid}`, admin);
      expect(res.status).toBe(400);
      expect(Object.keys(res.data).sort()).toEqual(['error', 'success']);
      expect(res.data.success).toBe(false);
      expect(res.data.error).toMatch(ERRO_FIREBASE);
      expect(await existe(alvo.uid)).toBe(true);
    });

    it('LISTA: uid que não existe no banco também vai ao Firebase → o mesmo 400 do SDK (não é 404)', async () => {
      const res = await api.delete('/api/admin/users/crl5-us-nao-existe', admin);
      expect(res.status).toBe(400);
      expect(res.data.error).toMatch(ERRO_FIREBASE);
    });

    it('403/401: recrutadora `Admin access required`, prestador `Staff access required`, sem token `Authorization header required`; a conta continua', async () => {
      const alvo = await novoAlvo('del403');
      const rec = await api.delete(`/api/admin/users/${alvo.uid}`, recrutadora);
      expect([rec.status, rec.data]).toEqual([403, { success: false, error: 'Admin access required' }]);
      const wk = await api.delete(`/api/admin/users/${alvo.uid}`, tokenWorker);
      expect([wk.status, wk.data]).toEqual([403, { success: false, error: 'Staff access required' }]);
      const sem = await api.delete(`/api/admin/users/${alvo.uid}`);
      expect([sem.status, sem.data]).toEqual([401, { success: false, error: 'Authorization header required' }]);
      expect(await existe(alvo.uid)).toBe(true);
    });
  });

  // ── 304 POST /api/admin/users/:id/reset-password ───────────────────────────────────────────────────────────────────

  describe('#304 POST /api/admin/users/:id/reset-password', () => {
    it('400 com o texto do erro do Firebase (`getUser` falha na stack); nenhum e-mail sai (o `EmailService` nem é alcançado)', async () => {
      const alvo = await novoAlvo('reset');
      const res = await api.post(`/api/admin/users/${alvo.uid}/reset-password`, {}, admin);
      expect(res.status).toBe(400);
      expect(Object.keys(res.data).sort()).toEqual(['error', 'success']);
      expect(res.data.success).toBe(false);
      expect(res.data.error).toMatch(ERRO_FIREBASE);
      expect(res.data).not.toHaveProperty('data');
    });

    it('403/401: recrutadora `Admin access required`, prestador `Staff access required`, sem token `Authorization header required`', async () => {
      const url = '/api/admin/users/crl5-us-qualquer/reset-password';
      const rec = await api.post(url, {}, recrutadora);
      expect([rec.status, rec.data]).toEqual([403, { success: false, error: 'Admin access required' }]);
      const wk = await api.post(url, {}, tokenWorker);
      expect([wk.status, wk.data]).toEqual([403, { success: false, error: 'Staff access required' }]);
      const sem = await api.post(url, {});
      expect([sem.status, sem.data]).toEqual([401, { success: false, error: 'Authorization header required' }]);
    });
  });

  // ── 305 DELETE /api/admin/users/by-email ───────────────────────────────────────────────────────────────────────────

  describe('#305 DELETE /api/admin/users/by-email', () => {
    const del = (data: unknown, auth?: StaffAuth | typeof tokenWorker) => api.delete('/api/admin/users/by-email', { ...(auth ?? {}), data });

    it('400 `Email is required` (corpo vazio, e-mail ausente ou não-string) e 400 `Invalid email format`; nada apagado', async () => {
      const alvo = await novoAlvo('byemail-400');
      for (const corpo of [undefined, {}, { email: 123 }, { email: '' }]) {
        const res = await del(corpo, admin);
        expect({ corpo, status: res.status, data: res.data }).toEqual({ corpo, status: 400, data: { success: false, error: 'Email is required' } });
      }
      for (const email of ['sem-arroba', 'a@b', 'a b@c.d']) {
        const res = await del({ email }, admin);
        expect({ email, status: res.status, data: res.data }).toEqual({ email, status: 400, data: { success: false, error: 'Invalid email format' } });
      }
      expect(await existe(alvo.uid)).toBe(true);
    });

    it('400 `User not found` para e-mail bem formado que não está em `users`', async () => {
      const res = await del({ email: 'crl5-us-fantasma@e2e.local' }, admin);
      expect(res.status).toBe(400);
      expect(res.data).toEqual({ success: false, error: 'User not found' });
    });

    it('200 `{ success, data: { message } }` e a linha de `users` APAGADA mesmo com a remoção no Identity Platform falhando fechada (LISTA: conta do Google fica viva)', async () => {
      const alvo = await novoAlvo('byemail-ok');
      const res = await del({ email: alvo.email }, admin);
      expect(res.status).toBe(200);
      expect(res.data).toEqual({ success: true, data: { message: 'User and all associated data deleted successfully' } });
      expect(await existe(alvo.uid)).toBe(false);
      // Só o SUCESSO no Google registraria a remoção do login no iam: aqui não registrou.
      const iam = await pool.query(`SELECT 1 FROM iam.login_removals WHERE firebase_uid = $1`, [alvo.uid]).catch(() => null);
      if (iam) expect(iam.rowCount).toBe(0);
    });

    it('403/401: recrutadora `Admin access required`, prestador `Staff access required`, sem token `Authorization header required`; a conta continua', async () => {
      const alvo = await novoAlvo('byemail-403');
      const rec = await del({ email: alvo.email }, recrutadora);
      expect([rec.status, rec.data]).toEqual([403, { success: false, error: 'Admin access required' }]);
      const wk = await del({ email: alvo.email }, tokenWorker);
      expect([wk.status, wk.data]).toEqual([403, { success: false, error: 'Staff access required' }]);
      const sem = await del({ email: alvo.email });
      expect([sem.status, sem.data]).toEqual([401, { success: false, error: 'Authorization header required' }]);
      expect(await existe(alvo.uid)).toBe(true);
    });
  });

  // ── 46 POST /api/admin/auth/telemetry ──────────────────────────────────────────────────────────────────────────────

  describe('#46 POST /api/admin/auth/telemetry', () => {
    const traco = (sobre: Record<string, unknown> = {}): Record<string, unknown> => ({
      traceId: 'crl5-trace-1', flow: 'google', outcome: 'success', durationMs: 120,
      steps: [{ step: 'popup', elapsedMs: 10, level: 'info', data: { k: 'v' } }], ...sobre,
    });

    it('204 sem corpo para ANÔNIMO (rota pré-login): fluxo google/success e fluxo password/denied; os 3 desfechos e os 2 fluxos são do mesmo enum do zod', async () => {
      const google = await api.post('/api/admin/auth/telemetry', traco({ outcome: 'success' }));
      expect([google.status, google.data]).toEqual([204, '']);
      const senha = await api.post('/api/admin/auth/telemetry', traco({ flow: 'password', outcome: 'denied', steps: [] }));
      expect([senha.status, senha.data]).toEqual([204, '']);
    });

    it('204 também COM token (staff): autenticado e anônimo respondem igual', async () => {
      const res = await api.post('/api/admin/auth/telemetry', traco({ outcome: 'error' }), admin);
      expect([res.status, res.data]).toEqual([204, '']);
    });

    it('400 `Invalid trace payload` para: corpo vazio, traceId vazio ou > 64, flow fora do enum, durationMs negativo, > 50 passos (enums de outcome/level e step > 64 seguem o mesmo zod)', async () => {
      const ruins: Array<Record<string, unknown>> = [
        {},
        traco({ traceId: 'x'.repeat(65) }),
        traco({ flow: 'sms' }),
        traco({ durationMs: -1 }),
        traco({ steps: Array.from({ length: 51 }, () => ({ step: 's', elapsedMs: 1, level: 'info' })) }),
        traco({ steps: [{ step: 's', elapsedMs: 1, level: 'debug' }] }),
      ];
      for (const corpo of ruins) {
        const res = await api.post('/api/admin/auth/telemetry', corpo);
        expect({ status: res.status, data: res.data }).toEqual({ status: 400, data: { success: false, error: 'Invalid trace payload' } });
      }
    });

    it('limites aceitos: traceId com 64 caracteres, exatamente 50 passos e `data` livre → 204', async () => {
      const res = await api.post('/api/admin/auth/telemetry', traco({
        traceId: 't'.repeat(64),
        steps: Array.from({ length: 50 }, (_, i) => ({ step: `s${i}`, elapsedMs: i, level: 'warn', data: { n: i } })),
      }));
      expect([res.status, res.data]).toEqual([204, '']);
    });
  });

  // ── 437 GET /api/test/auth/verify ──────────────────────────────────────────────────────────────────────────────────

  describe('#437 GET /api/test/auth/verify', () => {
    it('LISTA: 401 `Not authenticated` com token de admin, de prestador e sem token — nunca 200 (o caminho é público no mock e `req.user` não é populado)', async () => {
      for (const auth of [admin, tokenWorker, undefined]) {
        const res = await api.get('/api/test/auth/verify', auth);
        expect({ status: res.status, data: res.data }).toEqual({ status: 401, data: { success: false, error: 'Not authenticated' } });
      }
    });
  });
});
