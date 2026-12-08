/**
 * Caracterização L5 (auth-service) — grupo APARELHO DA CUIDADORA (5 rotas; T280 nº 501, 503, 502, 384, 385; card #72, T283).
 *
 *   501 GET  /v1/workers/:workerId/device              (serviço a serviço, guard OIDC)
 *   503 POST /v1/workers/:workerId/device/wiped        (idem)
 *   502 POST /v1/workers/:workerId/device              (idem)
 *   384 POST /api/admin/workers/:workerId/device/revoke  (staff, célula `worker_device:revoke`)
 *   385 GET  /api/admin/workers/:workerId/device/status  (idem)
 *
 * Congela o que as rotas FAZEM HOJE no monólito, para o auth-service (#48) passar no mesmo teste: status, corpo completo, efeito no banco.
 *
 * Dois modos, de propósito:
 *   - 384/385 e o guard das 3 rotas `/v1`: HTTP real contra a API da stack de teste (token mock de staff com país AR, Postgres real).
 *   - 501/502/503 DEPOIS do guard: o guard é OIDC do Google (`requireWorkerDeviceService`) e a stack não tem como emitir um id_token válido
 *     (`www.googleapis.com` → 127.0.0.1). Então o teste monta, em processo, o MESMO router (`createWorkerDeviceServiceRoutes`) com o
 *     MESMO controller (`WorkerDeviceController.fromPool`, Postgres real) trocando SÓ o guard por um passa-direto. É o mesmo desenho do
 *     `otpHttpHarness`: o dublê é a autenticação, nunca o dado. O guard em si é gravado no 1º bloco (403 fail-closed na API real).
 *
 * Efeitos para fora e provas de 0 chamada real (classe do catálogo de stub em `evidencias/rede-lotes.md`):
 *   - [FBAUTH] `revokeRefreshTokens` (384): `FIREBASE_AUTH_EMULATOR_HOST=firebase-emulator:9099` e o emulador NÃO sobe no job principal →
 *     `getaddrinfo ENOTFOUND` → `sessionsRevoked:false`. Se a chamada chegasse ao Firebase real o valor seria `true`.
 *   - [FCM] push de dados (384, classe F, sem porta): `fcm.googleapis.com` → 127.0.0.1 em `extra_hosts` (docker-compose.test.yml) e
 *     `oauth2.googleapis.com` idem → `pushSent:false` mesmo com token FCM cifrado no aparelho. Valor `true` = chegou ao FCM real.
 *     O bloqueio é provado no contêiner por `scripts/rede-bloqueada-no-conteiner.cjs` (que passou a listar `fcm.googleapis.com`).
 *   - [KMS] token FCM: passthrough base64 (`USE_KMS_ENCRYPTION=false` / `NODE_ENV=test`).
 *   - 501/502/503 em processo: o último `describe` espia `net.Socket.connect` e exige que nenhum destino seja fora de loopback.
 *
 * LISTA (comportamento gravado como está, sem conserto):
 *   - sem `Authorization` as 3 rotas `/v1` respondem 401 `Authorization header required` NA STACK DE TESTE (o mock auth barra antes do guard);
 *     em produção a classe é `service` e o guard OIDC responde 403 `{ error: 'Forbidden' }` também sem header.
 *   - `GET status` de worker que não existe responde 200 `hasActiveDevice:false` (não 404): o painel não distingue "sem aparelho" de "sem ficha".
 *   - `POST device` com corpo inválido de QUALQUER forma (falta `publicKey`, `installationId` não-string) responde `INVALID_INSTALLATION_ID`
 *     (o zod do controller não separa campos); o código `INVALID_PUBLIC_KEY` só sai com `publicKey` string vazia/gigante.
 *   - `POST device` de worker que não existe → 500 `REGISTER_DEVICE_FAILED` (FK), não 404.
 *   - `GET device` de worker sem aparelho → 200 `data:null` (não 404); `revoke` sem aparelho → 404 `NO_ACTIVE_DEVICE`.
 *   - `requestedByName` do painel vem de `users.display_name` do operador (`null` se o operador não tem linha em `users`).
 *   - recrutadora recebe 403 `Admin access required` (célula `worker_device:revoke` sob `untilEnforced: 'admin'`, engine desligado na stack de teste).
 */
import net from 'net';
import express from 'express';
import type { Server } from 'http';
import type { AddressInfo } from 'net';
import { randomUUID } from 'crypto';
import { Pool } from 'pg';
import { clienteApi, novoPool, UUID_INEXISTENTE, UUID_RE } from './helpers/caracterizacaoL1';
import { semearUsuarioStaff, semearWorkerSintetico, limparWorkersSinteticos } from './helpers/caracterizacaoL5';
import { staffAuth, type StaffAuth } from './helpers/staffAuth';
import { waitForBackend } from './helpers';

const api = clienteApi();
const b64 = (s: string): string => Buffer.from(s, 'utf8').toString('base64');

describe('L5 · auth · aparelho da cuidadora — 5 rotas (caracterização pela borda)', () => {
  let pool: Pool;
  let admin: StaffAuth;
  let recrutadora: StaffAuth;
  let tokenWorker: { headers: { Authorization: string } };
  const workers: string[] = [];

  async function novoWorker(): Promise<{ id: string; authUid: string }> {
    const w = await semearWorkerSintetico(pool);
    workers.push(w.id);
    return w;
  }
  async function semearAparelho(workerId: string, opts: { fcmToken?: string | null } = {}): Promise<{ installationId: string }> {
    const installationId = randomUUID();
    await pool.query(
      `INSERT INTO worker_devices (worker_id, installation_id, public_key, fcm_token_enc) VALUES ($1, $2, 'pk-sintetica', $3)`,
      [workerId, installationId, opts.fcmToken === undefined ? null : opts.fcmToken === null ? null : b64(opts.fcmToken)],
    );
    return { installationId };
  }
  const linhas = async (workerId: string): Promise<Array<Record<string, unknown>>> =>
    (await pool.query(
      `SELECT status, revoked_by, revoked_reason, (revoked_at IS NOT NULL) AS tem_revoked_at, (wiped_at IS NOT NULL) AS tem_wiped_at, fcm_token_enc, public_key
         FROM worker_devices WHERE worker_id = $1 ORDER BY registered_at, id`, [workerId])).rows;

  beforeAll(async () => {
    pool = novoPool();
    await waitForBackend(api);
    admin = await staffAuth('crl5-dev-admin', 'admin', 'AR');
    recrutadora = await staffAuth('crl5-dev-rec', 'recruiter', 'AR');
    tokenWorker = { headers: { Authorization: 'Bearer mock_' + Buffer.from(JSON.stringify({ uid: 'crl5-dev-worker', email: 'crl5-dev-worker@e2e.local', role: 'worker' })).toString('base64') } };
    await semearUsuarioStaff(pool, admin.uid, { nome: 'Operador Sintetico', role: 'admin' });
  });
  afterAll(async () => {
    await limparWorkersSinteticos(pool, workers);
    await pool.query(`DELETE FROM users WHERE firebase_uid = ANY($1)`, [['crl5-dev-admin', 'crl5-dev-rec', 'crl5-dev-worker']]);
    await pool.end();
  });

  // ── guard OIDC das rotas /v1 (501, 502, 503) na API real ───────────────────────────────────────────────────────────

  describe('#501 #502 #503 /v1/workers/:workerId/device* — guard de serviço fail-closed na API real', () => {
    const rotas: Array<{ nome: string; metodo: 'get' | 'post'; sufixo: string; corpo?: unknown }> = [
      { nome: '#501 GET device', metodo: 'get', sufixo: '/device' },
      { nome: '#502 POST device', metodo: 'post', sufixo: '/device', corpo: { installationId: UUID_INEXISTENTE, publicKey: 'pk' } },
      { nome: '#503 POST device/wiped', metodo: 'post', sufixo: '/device/wiped', corpo: { installationId: UUID_INEXISTENTE } },
    ];

    it.each(rotas)('$nome: token de usuário (staff e prestador) → 403 `{ error: "Forbidden" }`, nada gravado', async ({ metodo, sufixo, corpo }) => {
      const w = await novoWorker();
      for (const auth of [admin, tokenWorker]) {
        const res = metodo === 'get'
          ? await api.get(`/v1/workers/${w.id}${sufixo}`, auth)
          : await api.post(`/v1/workers/${w.id}${sufixo}`, corpo, auth);
        expect(res.status).toBe(403);
        expect(res.data).toEqual({ error: 'Forbidden' });
      }
      expect(await linhas(w.id)).toEqual([]);
    });

    it.each(rotas)('$nome: sem Authorization → 401 `Authorization header required` (o mock auth barra antes do guard; LISTA)', async ({ metodo, sufixo, corpo }) => {
      const res = metodo === 'get' ? await api.get(`/v1/workers/${UUID_INEXISTENTE}${sufixo}`) : await api.post(`/v1/workers/${UUID_INEXISTENTE}${sufixo}`, corpo);
      expect(res.status).toBe(401);
      expect(res.data).toEqual({ success: false, error: 'Authorization header required' });
    });

    it.each(rotas)('$nome: Bearer que não é token do mock → 401 `Invalid credentials`', async ({ metodo, sufixo, corpo }) => {
      const h = { headers: { Authorization: 'Bearer nao-e-um-id-token' } };
      const res = metodo === 'get' ? await api.get(`/v1/workers/${UUID_INEXISTENTE}${sufixo}`, h) : await api.post(`/v1/workers/${UUID_INEXISTENTE}${sufixo}`, corpo, h);
      expect(res.status).toBe(401);
      expect(res.data).toEqual({ success: false, error: 'Invalid credentials' });
    });
  });

  // ── 501/502/503 depois do guard (router e controller REAIS, só o guard é dublê) ────────────────────────────────────

  describe('#501 #502 #503 depois do guard — router e controller reais em processo, Postgres real', () => {
    let servidor: Server;
    let base = '';
    const chamar = async (metodo: 'GET' | 'POST', caminho: string, corpo?: unknown): Promise<{ status: number; body: any }> => {
      const res = await fetch(`${base}${caminho}`, {
        method: metodo,
        headers: { 'Content-Type': 'application/json' },
        ...(corpo === undefined ? {} : { body: JSON.stringify(corpo) }),
      });
      const texto = await res.text();
      return { status: res.status, body: texto ? JSON.parse(texto) : null };
    };

    beforeAll(async () => {
      const identity = await import('@modules/identity');
      const app = express();
      app.use(express.json());
      app.use('/v1', identity.createWorkerDeviceServiceRoutes((_req, _res, next) => next(), identity.WorkerDeviceController.fromPool(pool)));
      servidor = app.listen(0);
      await new Promise<void>((r) => servidor.once('listening', () => r()));
      base = `http://127.0.0.1:${(servidor.address() as AddressInfo).port}`;
    });
    afterAll(async () => {
      await new Promise<void>((r) => servidor.close(() => r()));
    });

    it('#502 201 `{ success, data: { deviceId, replacedPrevious:false } }`; grava 1 linha `ativo` com o token FCM cifrado (passthrough base64) e a chave pública', async () => {
      const w = await novoWorker();
      const inst = randomUUID();
      const res = await chamar('POST', `/v1/workers/${w.id}/device`, { installationId: inst, publicKey: 'pk-do-aparelho', fcmToken: 'fcm-token-sintetico' });
      expect(res.status).toBe(201);
      expect(Object.keys(res.body).sort()).toEqual(['data', 'success']);
      expect(Object.keys(res.body.data).sort()).toEqual(['deviceId', 'replacedPrevious']);
      expect(res.body.data.deviceId).toMatch(UUID_RE);
      expect(res.body.data.replacedPrevious).toBe(false);
      expect(await linhas(w.id)).toEqual([
        { status: 'ativo', revoked_by: null, revoked_reason: null, tem_revoked_at: false, tem_wiped_at: false, fcm_token_enc: b64('fcm-token-sintetico'), public_key: 'pk-do-aparelho' },
      ]);
    });

    it('#502 sem `fcmToken` (ausente ou null) grava `fcm_token_enc` NULL', async () => {
      const w = await novoWorker();
      expect((await chamar('POST', `/v1/workers/${w.id}/device`, { installationId: randomUUID(), publicKey: 'pk' })).status).toBe(201);
      expect((await linhas(w.id))[0].fcm_token_enc).toBeNull();
      const w2 = await novoWorker();
      expect((await chamar('POST', `/v1/workers/${w2.id}/device`, { installationId: randomUUID(), publicKey: 'pk', fcmToken: null })).status).toBe(201);
      expect((await linhas(w2.id))[0].fcm_token_enc).toBeNull();
    });

    it('#502 aparelho NOVO desliga o anterior na mesma transação: `replacedPrevious:true`, antigo vira `revogado/substituido`; um só ativo', async () => {
      const w = await novoWorker();
      await chamar('POST', `/v1/workers/${w.id}/device`, { installationId: randomUUID(), publicKey: 'pk-1' });
      const res = await chamar('POST', `/v1/workers/${w.id}/device`, { installationId: randomUUID(), publicKey: 'pk-2' });
      expect(res.status).toBe(201);
      expect(res.body.data.replacedPrevious).toBe(true);
      expect(await linhas(w.id)).toEqual([
        expect.objectContaining({ status: 'revogado', revoked_reason: 'substituido', revoked_by: null, tem_revoked_at: true, public_key: 'pk-1' }),
        expect.objectContaining({ status: 'ativo', revoked_reason: null, public_key: 'pk-2' }),
      ]);
    });

    it('#502 MESMA instalação registrada de novo: 201 `replacedPrevious:false` (só conta OUTRA instalação), mas a linha antiga também vira `revogado/substituido`', async () => {
      const w = await novoWorker();
      const inst = randomUUID();
      await chamar('POST', `/v1/workers/${w.id}/device`, { installationId: inst, publicKey: 'pk-1' });
      const res = await chamar('POST', `/v1/workers/${w.id}/device`, { installationId: inst, publicKey: 'pk-1b' });
      expect(res.status).toBe(201);
      expect(res.body.data.replacedPrevious).toBe(false);
      expect((await linhas(w.id)).map((l) => l.status)).toEqual(['revogado', 'ativo']);
    });

    it('#502 400 `{ success:false, error }` com código fixo: worker não-UUID, installationId fora do formato, publicKey vazia/gigante, fcmToken vazio; NADA gravado', async () => {
      const w = await novoWorker();
      const ok = { installationId: randomUUID(), publicKey: 'pk' };
      const casos: Array<[string, string, unknown]> = [
        ['INVALID_WORKER_ID', 'nao-e-uuid', ok],
        ['INVALID_INSTALLATION_ID', w.id, { ...ok, installationId: 'nao-uuid' }],
        ['INVALID_INSTALLATION_ID', w.id, { publicKey: 'pk' }], // LISTA: falta de campo cai neste código
        ['INVALID_INSTALLATION_ID', w.id, { installationId: randomUUID() }], // LISTA: falta `publicKey` também
        ['INVALID_INSTALLATION_ID', w.id, {}],
        ['INVALID_PUBLIC_KEY', w.id, { ...ok, publicKey: '' }],
        ['INVALID_PUBLIC_KEY', w.id, { ...ok, publicKey: 'x'.repeat(5000) }],
        ['INVALID_FCM_TOKEN', w.id, { ...ok, fcmToken: '' }],
        ['INVALID_FCM_TOKEN', w.id, { ...ok, fcmToken: 'x'.repeat(5000) }],
      ];
      for (const [codigo, id, corpo] of casos) {
        const res = await chamar('POST', `/v1/workers/${id === 'nao-e-uuid' ? 'nao-e-uuid' : id}/device`, corpo);
        expect({ caso: JSON.stringify(corpo).slice(0, 40), status: res.status, body: res.body }).toEqual({
          caso: JSON.stringify(corpo).slice(0, 40), status: 400, body: { success: false, error: codigo },
        });
      }
      expect(await linhas(w.id)).toEqual([]);
    });

    it('#502 worker que não existe → 500 `REGISTER_DEVICE_FAILED` (FK; LISTA: não é 404)', async () => {
      const res = await chamar('POST', `/v1/workers/${UUID_INEXISTENTE}/device`, { installationId: randomUUID(), publicKey: 'pk' });
      expect(res.status).toBe(500);
      expect(res.body).toEqual({ success: false, error: 'REGISTER_DEVICE_FAILED' });
    });

    it('#501 200 `{ success, data: { deviceId, installationId, publicKey } }` do aparelho ativo — e NUNCA o token FCM', async () => {
      const w = await novoWorker();
      const inst = randomUUID();
      const reg = await chamar('POST', `/v1/workers/${w.id}/device`, { installationId: inst, publicKey: 'pk-lida', fcmToken: 'fcm-nao-pode-sair' });
      const res = await chamar('GET', `/v1/workers/${w.id}/device`);
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ success: true, data: { deviceId: reg.body.data.deviceId, installationId: inst, publicKey: 'pk-lida' } });
      expect(JSON.stringify(res.body)).not.toContain('fcm');
    });

    it('#501 worker sem aparelho ativo (nunca teve, ou só tem revogado) → 200 `data:null`; worker não-UUID → 400 `INVALID_WORKER_ID`', async () => {
      const w = await novoWorker();
      expect(await chamar('GET', `/v1/workers/${w.id}/device`)).toEqual({ status: 200, body: { success: true, data: null } });
      await semearAparelho(w.id);
      await pool.query(`UPDATE worker_devices SET status = 'revogado', revoked_at = NOW(), revoked_reason = 'operador', revoked_by = 'crl5-dev-admin' WHERE worker_id = $1`, [w.id]);
      expect(await chamar('GET', `/v1/workers/${w.id}/device`)).toEqual({ status: 200, body: { success: true, data: null } });
      expect(await chamar('GET', `/v1/workers/nao-e-uuid/device`)).toEqual({ status: 400, body: { success: false, error: 'INVALID_WORKER_ID' } });
    });

    it('#503 200 `{ recorded:true }` na 1ª confirmação (grava `wiped_at` uma vez); repetir → `recorded:false`; instalação desconhecida → `recorded:false`', async () => {
      const w = await novoWorker();
      const { installationId } = await semearAparelho(w.id);
      const primeira = await chamar('POST', `/v1/workers/${w.id}/device/wiped`, { installationId });
      expect(primeira).toEqual({ status: 200, body: { success: true, data: { recorded: true } } });
      expect((await linhas(w.id))[0].tem_wiped_at).toBe(true);
      const estampa = (await pool.query(`SELECT wiped_at FROM worker_devices WHERE worker_id = $1`, [w.id])).rows[0].wiped_at as Date;
      expect(await chamar('POST', `/v1/workers/${w.id}/device/wiped`, { installationId })).toEqual({ status: 200, body: { success: true, data: { recorded: false } } });
      expect((await pool.query(`SELECT wiped_at FROM worker_devices WHERE worker_id = $1`, [w.id])).rows[0].wiped_at).toEqual(estampa);
      expect(await chamar('POST', `/v1/workers/${w.id}/device/wiped`, { installationId: randomUUID() })).toEqual({ status: 200, body: { success: true, data: { recorded: false } } });
    });

    it('#503 400 `INVALID_INSTALLATION_ID` para corpo sem installationId ou fora do formato; 400 `INVALID_WORKER_ID` para worker não-UUID', async () => {
      const w = await novoWorker();
      for (const corpo of [{}, { installationId: 'x' }, { installationId: 123 }]) {
        expect(await chamar('POST', `/v1/workers/${w.id}/device/wiped`, corpo)).toEqual({ status: 400, body: { success: false, error: 'INVALID_INSTALLATION_ID' } });
      }
      expect(await chamar('POST', `/v1/workers/nao-e-uuid/device/wiped`, { installationId: randomUUID() })).toEqual({ status: 400, body: { success: false, error: 'INVALID_WORKER_ID' } });
    });
  });

  // ── 385 GET status e 384 POST revoke na API real ───────────────────────────────────────────────────────────────────

  describe('#385 GET /api/admin/workers/:workerId/device/status', () => {
    it('200 `{ success, data: { hasActiveDevice, lastOperatorRevocation } }`: sem aparelho → `false` e `null`; com aparelho ativo → `true` e `null`', async () => {
      const w = await novoWorker();
      const sem = await api.get(`/api/admin/workers/${w.id}/device/status`, admin);
      expect(sem.status).toBe(200);
      expect(sem.data).toEqual({ success: true, data: { hasActiveDevice: false, lastOperatorRevocation: null } });
      await semearAparelho(w.id);
      const com = await api.get(`/api/admin/workers/${w.id}/device/status`, admin);
      expect(com.data).toEqual({ success: true, data: { hasActiveDevice: true, lastOperatorRevocation: null } });
    });

    it('LISTA: worker que não existe → 200 `hasActiveDevice:false` (não 404); `revoked_by`, id da instalação e chave pública nunca saem', async () => {
      const res = await api.get(`/api/admin/workers/${UUID_INEXISTENTE}/device/status`, admin);
      expect(res.status).toBe(200);
      expect(res.data).toEqual({ success: true, data: { hasActiveDevice: false, lastOperatorRevocation: null } });
    });

    it('400 `INVALID_WORKER_ID` para id que não é UUID', async () => {
      const res = await api.get(`/api/admin/workers/nao-e-uuid/device/status`, admin);
      expect(res.status).toBe(400);
      expect(res.data).toEqual({ success: false, error: 'INVALID_WORKER_ID' });
    });

    it('403 `Admin access required` para recrutadora, 403 `Staff access required` para prestador, 401 sem token', async () => {
      const w = await novoWorker();
      const rec = await api.get(`/api/admin/workers/${w.id}/device/status`, recrutadora);
      expect(rec.status).toBe(403);
      expect(rec.data).toEqual({ success: false, error: 'Admin access required' });
      const wk = await api.get(`/api/admin/workers/${w.id}/device/status`, tokenWorker);
      expect(wk.status).toBe(403);
      expect(wk.data).toEqual({ success: false, error: 'Staff access required' });
      const sem = await api.get(`/api/admin/workers/${w.id}/device/status`);
      expect(sem.status).toBe(401);
      expect(sem.data).toEqual({ success: false, error: 'Authorization header required' });
    });
  });

  describe('#384 POST /api/admin/workers/:workerId/device/revoke', () => {
    it('200 `{ deviceId, sessionsRevoked:false, pushSent:false }` SEM token FCM: marca `revogado/operador` com o uid do operador; segunda chamada → 404 `NO_ACTIVE_DEVICE`', async () => {
      const w = await novoWorker();
      await semearAparelho(w.id);
      const antes = (await pool.query(`SELECT id FROM worker_devices WHERE worker_id = $1`, [w.id])).rows[0].id as string;
      const res = await api.post(`/api/admin/workers/${w.id}/device/revoke`, {}, admin);
      expect(res.status).toBe(200);
      // Firebase não responde na stack (emulador ausente): `sessionsRevoked:false` = a chamada NÃO chegou ao Firebase. Sem token FCM não há push.
      expect(res.data).toEqual({ success: true, data: { deviceId: antes, sessionsRevoked: false, pushSent: false } });
      expect(await linhas(w.id)).toEqual([
        { status: 'revogado', revoked_by: admin.uid, revoked_reason: 'operador', tem_revoked_at: true, tem_wiped_at: false, fcm_token_enc: null, public_key: 'pk-sintetica' },
      ]);
      const outra = await api.post(`/api/admin/workers/${w.id}/device/revoke`, {}, admin);
      expect(outra.status).toBe(404);
      expect(outra.data).toEqual({ success: false, error: 'NO_ACTIVE_DEVICE' });
    });

    it('200 com token FCM cifrado no aparelho: `pushSent:false` (FCM e o OAuth do Google estão bloqueados na stack — `true` seria chamada real); o token cifrado fica na linha', async () => {
      const w = await novoWorker();
      await semearAparelho(w.id, { fcmToken: 'fcm-token-sintetico' });
      const t0 = Date.now();
      const res = await api.post(`/api/admin/workers/${w.id}/device/revoke`, {}, admin);
      expect(res.status).toBe(200);
      expect(res.data.data).toMatchObject({ sessionsRevoked: false, pushSent: false });
      expect(res.data.data.deviceId).toMatch(UUID_RE);
      expect(Date.now() - t0).toBeLessThan(30000); // falha rápido (conexão recusada), não pendura
      expect((await linhas(w.id))[0]).toMatchObject({ status: 'revogado', fcm_token_enc: b64('fcm-token-sintetico') });
    });

    it('depois do revoke o painel mostra `lastOperatorRevocation { revokedAt, wipedAt:null, requestedByName }` com o NOME do operador (`users.display_name`); `hasActiveDevice:false`', async () => {
      const w = await novoWorker();
      await semearAparelho(w.id);
      await api.post(`/api/admin/workers/${w.id}/device/revoke`, {}, admin);
      const res = await api.get(`/api/admin/workers/${w.id}/device/status`, admin);
      expect(res.status).toBe(200);
      expect(res.data.data.hasActiveDevice).toBe(false);
      expect(Object.keys(res.data.data.lastOperatorRevocation).sort()).toEqual(['requestedByName', 'revokedAt', 'wipedAt']);
      expect(res.data.data.lastOperatorRevocation).toMatchObject({ wipedAt: null, requestedByName: 'Operador Sintetico' });
      expect(new Date(res.data.data.lastOperatorRevocation.revokedAt).getTime()).toBeGreaterThan(Date.now() - 60000);
    });

    it('com a confirmação de apagamento (`wiped_at` gravado pelo #503) o painel passa a mostrar `wipedAt` preenchido', async () => {
      const w = await novoWorker();
      const { installationId } = await semearAparelho(w.id);
      await api.post(`/api/admin/workers/${w.id}/device/revoke`, {}, admin);
      await pool.query(`UPDATE worker_devices SET wiped_at = NOW() WHERE worker_id = $1 AND installation_id = $2`, [w.id, installationId]);
      const res = await api.get(`/api/admin/workers/${w.id}/device/status`, admin);
      expect(res.data.data.lastOperatorRevocation.wipedAt).toEqual(expect.any(String));
    });

    it('revogar por `substituido` (troca de celular) NÃO conta como revogação de operador no painel', async () => {
      const w = await novoWorker();
      await semearAparelho(w.id);
      await pool.query(`UPDATE worker_devices SET status = 'revogado', revoked_at = NOW(), revoked_reason = 'substituido' WHERE worker_id = $1`, [w.id]);
      const res = await api.get(`/api/admin/workers/${w.id}/device/status`, admin);
      expect(res.data.data).toEqual({ hasActiveDevice: false, lastOperatorRevocation: null });
    });

    it('404 `NO_ACTIVE_DEVICE` sem aparelho; 400 `INVALID_WORKER_ID` para não-UUID; nenhuma linha criada', async () => {
      const w = await novoWorker();
      const sem = await api.post(`/api/admin/workers/${w.id}/device/revoke`, {}, admin);
      expect(sem.status).toBe(404);
      expect(sem.data).toEqual({ success: false, error: 'NO_ACTIVE_DEVICE' });
      const ruim = await api.post(`/api/admin/workers/nao-e-uuid/device/revoke`, {}, admin);
      expect(ruim.status).toBe(400);
      expect(ruim.data).toEqual({ success: false, error: 'INVALID_WORKER_ID' });
      expect(await linhas(w.id)).toEqual([]);
    });

    it('403 para recrutadora e para prestador, 401 sem token — e o aparelho continua ATIVO', async () => {
      const w = await novoWorker();
      await semearAparelho(w.id);
      const rec = await api.post(`/api/admin/workers/${w.id}/device/revoke`, {}, recrutadora);
      expect(rec.status).toBe(403);
      expect(rec.data).toEqual({ success: false, error: 'Admin access required' });
      const wk = await api.post(`/api/admin/workers/${w.id}/device/revoke`, {}, tokenWorker);
      expect(wk.status).toBe(403);
      expect(wk.data).toEqual({ success: false, error: 'Staff access required' });
      const sem = await api.post(`/api/admin/workers/${w.id}/device/revoke`, {});
      expect(sem.status).toBe(401);
      expect((await linhas(w.id)).map((l) => l.status)).toEqual(['ativo']);
    });
  });

  // ── 0 chamada real (parte em processo) ─────────────────────────────────────────────────────────────────────────────

  describe('0 chamada real', () => {
    it('as 3 rotas /v1 em processo e a API real não abrem socket fora de loopback (o espião enxerga o tráfego; FCM/Firebase ficam fora do alcance)', async () => {
      const identity = await import('@modules/identity');
      const app = express();
      app.use(express.json());
      app.use('/v1', identity.createWorkerDeviceServiceRoutes((_q, _s, next) => next(), identity.WorkerDeviceController.fromPool(pool)));
      const servidor = app.listen(0);
      await new Promise<void>((r) => servidor.once('listening', () => r()));
      const porta = (servidor.address() as AddressInfo).port;

      const destinos: string[] = [];
      const original = net.Socket.prototype.connect;
      const espia = jest.spyOn(net.Socket.prototype, 'connect').mockImplementation(function (this: net.Socket, ...args: unknown[]) {
        const primeiro = Array.isArray(args[0]) ? args[0][0] : args[0];
        const alvo = primeiro as { host?: string; path?: string } | number | string;
        destinos.push(typeof alvo === 'object' && alvo !== null ? (alvo.host ?? alvo.path ?? 'localhost') : String(args[1] ?? 'localhost'));
        return (original as (...a: unknown[]) => net.Socket).apply(this, args);
      } as never);
      try {
        const w = await novoWorker();
        const inst = randomUUID();
        const base = `http://127.0.0.1:${porta}/v1/workers/${w.id}/device`;
        const post = await fetch(base, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ installationId: inst, publicKey: 'pk', fcmToken: 'fcm-sintetico' }) });
        const get = await fetch(base);
        const wiped = await fetch(`${base}/wiped`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ installationId: inst }) });
        const reva = await api.post(`/api/admin/workers/${w.id}/device/revoke`, {}, admin);
        expect([post.status, get.status, wiped.status, reva.status]).toEqual([201, 200, 200, 200]);
        expect(reva.data.data).toMatchObject({ sessionsRevoked: false, pushSent: false });
      } finally {
        espia.mockRestore();
        await new Promise<void>((r) => servidor.close(() => r()));
      }
      expect(destinos.length).toBeGreaterThan(0); // loopback/banco aparecem: zero não seria prova
      expect(destinos.filter((d) => !/^(127\.0\.0\.1|localhost|::1|::ffff:127\.0\.0\.1)$/.test(d) && !d.startsWith('/'))).toEqual([]);
    });
  });
});
