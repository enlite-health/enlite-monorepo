/**
 * Caracterização R1 (provider) — FICHA DO PRESTADOR NO PAINEL, 4 rotas (T280 nº 382, 387, 388, 391; card #72, T283).
 *
 *   382 PATCH /api/admin/workers/:id/test-flag      (admin; célula `worker:update` sob `untilEnforced: admin`)
 *   388 GET   /api/admin/workers/case-options       (staff; `worker:read`)
 *   391 POST  /api/admin/workers/map                (staff; `worker_address:read`)
 *   387 GET   /api/admin/workers/by-phone           (staff OU chave de API; `worker_pii:read`)
 *
 * Congela o que as rotas FAZEM HOJE no monólito, para o provider-service passar no mesmo teste: status, corpo, efeito no banco.
 * HTTP real contra a API da stack de teste (token mock de staff com país AR/BR), Postgres real, nenhum mock de dado. Massa sintética:
 * prestadores `crr1-w-*` ("Prestador Sintetico", `semearWorkerSintetico`), telefones `+54911000099xx` (faixa fictícia), vagas `crr1-*`.
 *
 * Efeitos para fora e como foram neutralizados:
 *   - [KMS] (`AdminWorkersMapController.ts:43` e `AdminWorkersDetailBuilder.ts:104`, classe de infra transversal): a stack roda com
 *     `USE_KMS_ENCRYPTION=false`/`NODE_ENV=test` — o KMS é passthrough base64 e `cloudkms.googleapis.com` resolve para 127.0.0.1 em `extra_hosts`.
 *     Prova no teste: o nome sai decifrado de um base64 local ("Prestador Sintetico"); chamada ao KMS real falharia a request inteira.
 *   - 382/388/391/387 não têm outro efeito para fora. A porta de CHAVE DE API do `by-phone` (o triage-service/Luz) NÃO é alcançável pela borda da
 *     stack (`USE_MOCK_AUTH=true` e sem `ENLITE_API_KEYS`): fica fora e é coberta em processo por `permission-enforcement-all-families` (bloco 6).
 *
 * LISTA (comportamento gravado como está, sem conserto):
 *   - `test-flag` com `:id` não-UUID responde 500 `Failed to update test flag` (cast do Postgres), não 400/404; worker ABSORVIDO num merge
 *     (`merged_into_id`) responde 404; a trilha `worker_admin_audit_log` sempre grava `before: null` (nunca o valor anterior).
 *   - `by-phone` com prestador (role `worker`) responde 401 SEM corpo (o guard de staff-ou-chave usa `res.status(401).end()`), enquanto as demais
 *     rotas do painel respondem 403 `Staff access required`. Recrutadora lê o dossiê inteiro (200).
 *   - `by-phone` acha o prestador por qualquer variante do número AR (`+549…`, `549…`, só o local) e NÃO acha ficha absorvida num merge (404).
 *   - `case-options`: vaga com `status` NULL some da lista (o `NOT IN ('CLOSED','DE_BAJA')` da query é NULL para ela); a ordem é número do caso
 *     decrescente, depois vaga decrescente; o rótulo é `título — nome do paciente` (sem paciente, só o título).
 *   - `map`: `limit` e chaves desconhecidas são validados pelo zod `.strict()`; prestador SEM coordenada continua na resposta com `lat/lng: null`
 *     e, com centro+raio, entra TODO prestador do país sem coordenada (inclusive o que não tem área nenhuma): só quem TEM coordenada fora do raio sai;
 *     DISABLED fica fora por padrão, mas volta com `status: ['DISABLED']`; `documentsComplete` é `status === 'REGISTERED'`; `truncated` vira true
 *     sempre que o `limit` corta a lista (não só no teto de 500) e `total` segue o do filtro inteiro.
 */
import { Pool } from 'pg';
import { clienteApi, novoPool, UUID_INEXISTENTE } from './helpers/caracterizacaoL1';
import { cleanWorkerProfile, completeWorkerProfile } from './helpers/aptoWorkerFixture';
import { headersPrestador, limparWorkersSinteticos, semearWorkerSintetico } from './helpers/caracterizacaoL5';
import { tokenMock } from './helpers/permissionFamilyHarness';
import { setWorkerStatusForTest } from './helpers/setWorkerStatusForTest';
import { staffAuth, type StaffAuth } from './helpers/staffAuth';
import { waitForBackend } from './helpers';

const api = clienteApi();
const PREFIXO = 'crr1-';
const PROVINCIA = 'crr1-provincia';
const CENTRO = { lat: -34.6, lng: -58.4 };

describe('R1 · provider · ficha do prestador no painel — rotas 382, 387, 388, 391 (caracterização pela borda)', () => {
  let pool: Pool;
  let admin: StaffAuth;
  let recrutadora: StaffAuth;
  const semGrant = { headers: { Authorization: tokenMock('crr1-adm-sem-grant', 'recruiter') } };
  const ids: string[] = [];

  /** REGISTERED exige cadastro completo (trigger do banco): `completeWorkerProfile` troca o nome para "Ficticia Teste". */
  async function novoWorker(campos: { phone?: string; status?: 'REGISTERED' | 'DISABLED'; merged?: string } = {}): Promise<string> {
    const { id } = await semearWorkerSintetico(pool, PREFIXO);
    ids.push(id);
    await pool.query(`UPDATE workers SET phone = $2, merged_into_id = $3 WHERE id = $1`, [id, campos.phone ?? null, campos.merged ?? null]);
    if (campos.status === 'REGISTERED') await completeWorkerProfile(pool, id);
    if (campos.status) await setWorkerStatusForTest(pool, id, campos.status);
    return id;
  }
  async function area(workerId: string, lat: number | null, lng: number | null, extra: { city?: string } = {}): Promise<void> {
    await pool.query(
      `INSERT INTO worker_service_areas (worker_id, latitude, longitude, state, city, neighborhood, country) VALUES ($1, $2, $3, $4, $5, 'crr1-bairro', 'AR')`,
      [workerId, lat, lng, PROVINCIA, extra.city ?? 'crr1-cidade'],
    );
  }

  beforeAll(async () => {
    pool = novoPool();
    await waitForBackend(api);
    admin = await staffAuth('crr1-adm-admin', 'admin', 'AR');
    recrutadora = await staffAuth('crr1-adm-rec', 'recruiter', 'AR');
  });
  afterAll(async () => {
    await pool.query(`DELETE FROM job_postings WHERE title LIKE 'crr1-%'`);
    await pool.query(`DELETE FROM patients WHERE clickup_task_id LIKE 'crr1-%'`);
    await cleanWorkerProfile(pool, ids);
    await pool.query(`DELETE FROM worker_admin_audit_log WHERE worker_id = ANY($1::uuid[])`, [ids]);
    await pool.query(`UPDATE workers SET merged_into_id = NULL WHERE id = ANY($1::uuid[])`, [ids]);
    await limparWorkersSinteticos(pool, ids);
    await pool.end();
  });

  describe('382 PATCH test-flag', () => {
    let alvo = '';
    beforeAll(async () => { alvo = await novoWorker(); });
    const marca = async (): Promise<boolean> => (await pool.query(`SELECT is_test FROM workers WHERE id = $1`, [alvo])).rows[0].is_test;

    it('admin: 200 `{ data: { isTest } }` liga e desliga, grava `workers.is_test` e a trilha `worker_admin_audit_log` (before sempre null)', async () => {
      expect(await marca()).toBe(false);
      const liga = await api.patch(`/api/admin/workers/${alvo}/test-flag`, { isTest: true }, admin);
      expect([liga.status, liga.data]).toEqual([200, { success: true, data: { isTest: true } }]);
      expect(await marca()).toBe(true);
      const desliga = await api.patch(`/api/admin/workers/${alvo}/test-flag`, { isTest: false }, admin);
      expect([desliga.status, desliga.data]).toEqual([200, { success: true, data: { isTest: false } }]);
      expect(await marca()).toBe(false);
      // Só a linha do isTest: ligar grava também a dispensa de celular (linha `phoneVerificationWaived`, coberta em test-flag-dispensa-otp.e2e).
      const trilha = await pool.query(`SELECT event_type, field_name, changes, actor_type FROM worker_admin_audit_log WHERE worker_id = $1 AND field_name = 'isTest' ORDER BY created_at, id`, [alvo]);
      expect(trilha.rows.map((r) => r.changes)).toEqual([{ before: null, after: true }, { before: null, after: false }]);
      expect(trilha.rows[0]).toMatchObject({ event_type: 'UPDATED', field_name: 'isTest', actor_type: 'HUMAN' });
    });

    it('recrutadora: 403 `Admin access required` e nada muda; prestador: 403 `Staff access required`; sem token: 401', async () => {
      const rec = await api.patch(`/api/admin/workers/${alvo}/test-flag`, { isTest: true }, recrutadora);
      expect([rec.status, rec.data]).toEqual([403, { success: false, error: 'Admin access required' }]);
      const prest = await api.patch(`/api/admin/workers/${alvo}/test-flag`, { isTest: true }, headersPrestador('crr1-adm-worker'));
      expect([prest.status, prest.data]).toEqual([403, { success: false, error: 'Staff access required' }]);
      expect((await api.patch(`/api/admin/workers/${alvo}/test-flag`, { isTest: true })).status).toBe(401);
      expect(await marca()).toBe(false);
    });

    it('400 `Invalid body` com `details` do zod para corpo sem boolean; 404 `Worker not found` para UUID inexistente e para ficha ABSORVIDA; LISTA: `:id` não-UUID responde 500', async () => {
      const ruim = await api.patch(`/api/admin/workers/${alvo}/test-flag`, { isTest: 'sim' }, admin);
      expect(ruim.status).toBe(400);
      expect(ruim.data).toMatchObject({ success: false, error: 'Invalid body', details: { fieldErrors: { isTest: ['Expected boolean, received string'] } } });
      expect((await api.patch(`/api/admin/workers/${alvo}/test-flag`, {}, admin)).status).toBe(400);
      const naoAchou = await api.patch(`/api/admin/workers/${UUID_INEXISTENTE}/test-flag`, { isTest: true }, admin);
      expect([naoAchou.status, naoAchou.data]).toEqual([404, { success: false, error: 'Worker not found' }]);
      const absorvido = await novoWorker({ merged: alvo });
      const res = await api.patch(`/api/admin/workers/${absorvido}/test-flag`, { isTest: true }, admin);
      expect([res.status, res.data]).toEqual([404, { success: false, error: 'Worker not found' }]);
      const lixo = await api.patch(`/api/admin/workers/nao-e-uuid/test-flag`, { isTest: true }, admin);
      expect([lixo.status, lixo.data]).toEqual([500, { success: false, error: 'Failed to update test flag' }]);
    });
  });

  describe('388 GET case-options', () => {
    beforeAll(async () => {
      await pool.query(`INSERT INTO patients (clickup_task_id, first_name, last_name, country) VALUES ('crr1-pac-co', 'Paciente', 'Sintetico', 'AR')`);
      const pac = (await pool.query(`SELECT id FROM patients WHERE clickup_task_id = 'crr1-pac-co'`)).rows[0].id;
      const vaga = (titulo: string, status: string | null, caso: number | null, paciente: string | null, pais = 'AR') =>
        pool.query(`INSERT INTO job_postings (title, status, case_number, patient_id, country) VALUES ($1, $2, $3, $4, $5)`, [titulo, status, caso, paciente, pais]);
      await vaga('crr1-vaga-a', 'SEARCHING', 910001, pac);
      await vaga('crr1-vaga-b', 'SEARCHING', 910002, null);
      await vaga('crr1-vaga-fechada', 'CLOSED', 910003, null);
      await vaga('crr1-vaga-de-baja', 'DE_BAJA', 910004, null);
      await vaga('crr1-vaga-sem-status', null, 910005, null);
    });

    it('200 `{ data: [{ value, label }] }` só com vagas vivas, do caso mais novo ao mais antigo; rótulo = `título — paciente`; LISTA: CLOSED, DE_BAJA e status NULL ficam de fora', async () => {
      const res = await api.get('/api/admin/workers/case-options', admin);
      expect(res.status).toBe(200);
      const meus = (res.data.data as Array<{ value: string; label: string }>).filter((o) => o.label.startsWith('crr1-'));
      expect(meus.map((o) => o.label)).toEqual(['crr1-vaga-b', 'crr1-vaga-a — Paciente Sintetico']);
      expect(Object.keys(meus[0]).sort()).toEqual(['label', 'value']);
    });

    it('recrutadora também lista (200, mesmo conjunto); prestador 403; sem token 401; staff sem país concedido 403 COUNTRY_SCOPE_REQUIRED', async () => {
      const rec = await api.get('/api/admin/workers/case-options', recrutadora);
      expect(rec.status).toBe(200);
      expect((rec.data.data as Array<{ label: string }>).filter((o) => o.label.startsWith('crr1-')).length).toBe(2);
      expect((await api.get('/api/admin/workers/case-options', headersPrestador('crr1-adm-worker'))).data).toEqual({ success: false, error: 'Staff access required' });
      expect((await api.get('/api/admin/workers/case-options')).status).toBe(401);
      const sg = await api.get('/api/admin/workers/case-options', semGrant);
      expect([sg.status, sg.data.error]).toEqual([403, 'COUNTRY_SCOPE_REQUIRED']);
    });
  });

  describe('391 POST map', () => {
    let comCoord = '';
    let semCoord = '';
    let longe = '';
    let desativado = '';
    let semArea = '';
    beforeAll(async () => {
      semArea = await novoWorker();
      comCoord = await novoWorker({ status: 'REGISTERED' });
      await area(comCoord, CENTRO.lat + 0.01, CENTRO.lng + 0.01);
      semCoord = await novoWorker();
      await area(semCoord, null, null);
      longe = await novoWorker({ status: 'REGISTERED' });
      await area(longe, CENTRO.lat + 0.9, CENTRO.lng + 0.9);
      desativado = await novoWorker({ status: 'DISABLED' });
      await area(desativado, CENTRO.lat + 0.01, CENTRO.lng + 0.02);
    });
    const mapa = (corpo: object, auth: StaffAuth | { headers: { Authorization: string } } = admin) => api.post('/api/admin/workers/map', corpo, auth);
    const pontos = (res: { data: { data: Array<{ id: string }> } }) => res.data.data.filter((p) => ids.includes(p.id));

    it('400 `Invalid map filters` sem escopo, com raio sem centro, com chave desconhecida, país fora de AR/BR ou limit fora de 1..500; nenhum dado sai', async () => {
      const casos: Array<[object, string]> = [
        [{ country: 'AR' }, 'scope required: center+radius_km, or state/city'],
        [{ country: 'AR', radius_km: 5, state: PROVINCIA }, 'radius_km requires center'],
        [{ country: 'AR', state: PROVINCIA, foo: 1 }, "Unrecognized key(s) in object: 'foo'"],
      ];
      for (const [corpo, msg] of casos) {
        const res = await mapa(corpo);
        expect([res.status, res.data.error, res.data.details.formErrors]).toEqual([400, 'Invalid map filters', [msg]]);
      }
      for (const corpo of [{ country: 'XX', state: PROVINCIA }, { country: 'AR', state: PROVINCIA, limit: 501 }, { country: 'AR', state: PROVINCIA, limit: 0 }]) {
        expect([(await mapa(corpo)).status, (await mapa(corpo)).data.error]).toEqual([400, 'Invalid map filters']);
      }
    });

    it('por província: 200 `{ data, total, withoutCoordinates, truncated }`; REGISTERED e INCOMPLETE entram, DISABLED fica fora; sem coordenada sai com lat/lng null; nome decifrado do KMS local', async () => {
      const res = await mapa({ country: 'AR', state: PROVINCIA });
      expect(res.status).toBe(200);
      expect(Object.keys(res.data).sort()).toEqual(['data', 'success', 'total', 'truncated', 'withoutCoordinates']);
      expect(res.data.truncated).toBe(false);
      expect([res.data.total, res.data.withoutCoordinates]).toEqual([3, 1]);
      expect(pontos(res).map((p) => p.id).sort()).toEqual([comCoord, longe, semCoord].sort());
      const ponto = res.data.data.find((p: { id: string }) => p.id === comCoord);
      expect(ponto).toEqual({
        id: comCoord, name: 'Ficticia Teste', lat: CENTRO.lat + 0.01, lng: CENTRO.lng + 0.01, status: 'REGISTERED', documentsComplete: true,
        profession: 'CAREGIVER', city: 'crr1-cidade', neighborhood: 'crr1-bairro', state: PROVINCIA, distanceKm: null,
      });
      const incompleto = res.data.data.find((p: { id: string }) => p.id === semCoord);
      expect(incompleto).toMatchObject({ lat: null, lng: null, status: 'INCOMPLETE_REGISTER', documentsComplete: false, distanceKm: null });
    });

    it('centro + raio: ordena por distância e informa `distanceKm`; quem tem coordenada FORA do raio sai, quem não tem coordenada FICA (lat/lng null); LISTA: prestador SEM NENHUMA área também entra, de qualquer lugar do país', async () => {
      const res = await mapa({ country: 'AR', center: CENTRO, radius_km: 5 });
      expect(res.status).toBe(200);
      const meus = pontos(res);
      expect(meus[0].id).toBe(comCoord);
      expect(meus.map((p) => p.id)).toEqual(expect.arrayContaining([comCoord, semCoord, semArea]));
      expect(meus.map((p) => p.id)).not.toContain(longe);
      expect(meus.map((p) => p.id)).not.toContain(desativado);
      const dist = (res.data.data.find((p: { id: string }) => p.id === comCoord) as { distanceKm: number }).distanceKm;
      expect(dist).toBeGreaterThan(1);
      expect(dist).toBeLessThan(3);
      expect(res.data.data.find((p: { id: string }) => p.id === semCoord)).toMatchObject({ lat: null, lng: null, distanceKm: null });
      expect(res.data.data.some((p: { id: string }) => p.id === longe)).toBe(false);
    });

    it('`status: ["DISABLED"]` traz o desativado; `limit: 1` corta a lista mas `total` segue o do filtro inteiro e `truncated` vira true', async () => {
      const dis = await mapa({ country: 'AR', state: PROVINCIA, status: ['DISABLED'] });
      expect(pontos(dis).map((p) => p.id)).toEqual([desativado]);
      const um = await mapa({ country: 'AR', state: PROVINCIA, limit: 1 });
      expect([um.data.data.length, um.data.total, um.data.truncated]).toEqual([1, 3, true]);
    });

    it('recrutadora lê (200) com o nome; prestador 403 `Staff access required`; sem token 401; staff sem país concedido 403 COUNTRY_SCOPE_REQUIRED; país BR para staff AR+BR responde 200 vazio', async () => {
      const rec = await mapa({ country: 'AR', state: PROVINCIA }, recrutadora);
      expect([rec.status, pontos(rec).length, rec.data.data.find((p: { id: string }) => p.id === semCoord).name]).toEqual([200, 3, 'Prestador Sintetico']);
      expect((await mapa({ country: 'AR', state: PROVINCIA }, headersPrestador('crr1-adm-worker'))).data).toEqual({ success: false, error: 'Staff access required' });
      expect((await api.post('/api/admin/workers/map', { country: 'AR', state: PROVINCIA })).status).toBe(401);
      const sg = await mapa({ country: 'AR', state: PROVINCIA }, semGrant);
      expect([sg.status, sg.data.error]).toEqual([403, 'COUNTRY_SCOPE_REQUIRED']);
      const br = await mapa({ country: 'BR', state: PROVINCIA });
      expect([br.status, pontos(br).length]).toEqual([200, 0]);
    });
  });

  describe('387 GET by-phone', () => {
    const FONE = '+5491100009911';
    let alvo = '';
    beforeAll(async () => {
      alvo = await novoWorker({ phone: FONE });
      await novoWorker({ phone: '+5491100009912', merged: alvo });
    });
    const porFone = (phone: string, auth: StaffAuth | { headers: { Authorization: string } } = admin) =>
      api.get('/api/admin/workers/by-phone', { ...auth, params: { phone } });

    it('200 com o dossiê do prestador (id, e-mail, telefone, país, status, nome decifrado) achado pelo número exato E por variantes AR (`549…`, só o local, com espaços e hífen)', async () => {
      for (const phone of [FONE, '5491100009911', '1100009911', '+54 9 11 0000-9911']) {
        const res = await porFone(phone);
        expect({ phone, status: res.status, id: res.data.data?.id }).toEqual({ phone, status: 200, id: alvo });
      }
      const res = await porFone(FONE);
      expect(res.data.success).toBe(true);
      expect(res.data.data).toMatchObject({ id: alvo, phone: FONE, country: 'AR', status: 'INCOMPLETE_REGISTER', platform: 'enlite_app' });
      expect(JSON.stringify(res.data.data)).toContain('Prestador');
      expect(Object.keys(res.data.data)).toEqual(expect.arrayContaining(['id', 'email', 'phone', 'whatsappPhone', 'country', 'timezone', 'status', 'createdAt']));
    });

    it('400 `Query parameter "phone" is required` sem número ou só com letras; 404 `Worker not found` para número desconhecido e para ficha ABSORVIDA num merge', async () => {
      const exigido = { success: false, error: 'Query parameter "phone" is required' };
      for (const phone of ['', '   ', 'abc']) {
        const res = await porFone(phone);
        expect({ phone, status: res.status, data: res.data }).toEqual({ phone, status: 400, data: exigido });
      }
      expect((await api.get('/api/admin/workers/by-phone', admin)).data).toEqual(exigido);
      for (const phone of ['+5491100009999', '+5491100009912']) {
        const res = await porFone(phone);
        expect({ phone, status: res.status, data: res.data }).toEqual({ phone, status: 404, data: { success: false, error: 'Worker not found' } });
      }
    });

    it('recrutadora lê o dossiê (200); sem token 401; LISTA: prestador responde 401 SEM corpo (não 403); staff sem país concedido 403 COUNTRY_SCOPE_REQUIRED', async () => {
      expect((await porFone(FONE, recrutadora)).status).toBe(200);
      expect((await api.get('/api/admin/workers/by-phone', { params: { phone: FONE } })).status).toBe(401);
      const prest = await porFone(FONE, headersPrestador('crr1-adm-worker'));
      expect([prest.status, prest.data]).toEqual([401, '']);
      const sg = await porFone(FONE, semGrant);
      expect([sg.status, sg.data.error]).toEqual([403, 'COUNTRY_SCOPE_REQUIRED']);
    });

    it('a leitura deixa trilha com o id do prestador e NUNCA o telefone (`resource_access_log`)', async () => {
      await porFone(FONE);
      const linhas = await pool.query(`SELECT resource_id, action FROM resource_access_log WHERE operator_uid = $1 AND resource_id = $2`, [admin.uid, alvo]);
      expect(linhas.rowCount).toBeGreaterThan(0);
      expect(linhas.rows[0].action).toBe('read_by_phone');
      expect(JSON.stringify(linhas.rows)).not.toContain('5491100009911');
    });
  });
});
