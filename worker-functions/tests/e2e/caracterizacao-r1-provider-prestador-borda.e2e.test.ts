/**
 * Caracterização R1 (provider) — BORDA DO PRESTADOR: itinerário, webhook interno e webhook do Talentum (3 rotas; T280 nº 481, 427, 447; card #72, T283).
 *
 *   481 GET  /api/workers/me/itinerary                    (prestador autenticado; identidade só do token)
 *   427 POST /api/internal/workers/webhook                (serviço a serviço, `x-api-key`)
 *   447 POST /api/webhooks/talentum/prescreening          (parceiro Talentum; ack que guarda na inbox)
 *
 * Congela o que as rotas FAZEM HOJE no monólito, para o provider-service passar no mesmo teste: status, corpo, efeito no banco.
 * HTTP real contra a API da stack de teste (token mock), Postgres real, nenhum mock de dado. Massa sintética: prestadores `crr1-w-*`
 * ("Prestador Sintetico"), cenário de itinerário `T058B` (paciente "QA058", sem texto clínico), corpos do Talentum `crr1-*` (`@e2e.local`).
 *
 * Efeitos para fora e como foram neutralizados:
 *   - 481, 427: nenhum.
 *   - 447 [PUBSUB] (T280: `ProcessTalentumPrescreening.ts:726` e o `TalentumInboxPublisher` do ack): o `PubSubClient` é MOCK em `NODE_ENV=test` e
 *     `pubsub.googleapis.com` resolve para 127.0.0.1 (`extra_hosts`). Prova na asserção: a linha da inbox FICA `RECEIVED` com 0 tentativas —
 *     se o publish chegasse a um assinante o processador a levaria a `PROCESSED`/`FAILED`; e o espelho `talentum_prescreenings` não é criado.
 *   - 447 [GOOGLE_OIDC] (T280 aponta `verifyIdToken` em `matching/.../TalentumWebhookController.ts:119`): esse é o controller da rota 448, DUPLICATA
 *     NÃO MONTADA (sem call-site em `src`). A rota que RESPONDE (447, `integration/.../webhookRoutes.ts`) não usa OIDC: usa a chave do parceiro
 *     (`X-Partner-Key`), que o `PartnerAuthMiddleware` dispensa com `USE_MOCK_AUTH=true`. Por isso 448 fica FORA deste lote (ver relatório do PR).
 *
 * LISTA (comportamento gravado como está, sem conserto):
 *   - 481: staff e conta sem ficha recebem 403 `Access denied` / `Negado (sem recurso)` (Cedar nega antes do use case), nunca `ACCOUNT_INACTIVE`;
 *     o `cursor` é o instante da leitura em base64 (muda a cada chamada); só o prestador DISABLED chega ao `ACCOUNT_INACTIVE` do use case.
 *   - 427: na stack de teste a rota NUNCA responde 200: sem `x-api-key` é 401 `API key required` e COM qualquer chave é 401 `Invalid credentials`
 *     (não há `ENLITE_API_KEYS`); o 200 `Webhook received` só existe com chave de serviço válida. GET na mesma URL responde 403 `{ error: "Forbidden" }` (guarda do prefixo /api/internal), não 404. O handler não faz nada além de responder.
 *   - 447: sem `X-Partner-Key` responde 200 mesmo assim (a chave só é exigida fora de `USE_MOCK_AUTH`; em prd é 401); `action` desconhecida é
 *     ACEITA (200, linha com ids nulos para o processador marcar como não suportada); o ack valida só `action` + ids e NÃO o schema completo
 *     (Zod roda depois, no processador); o corpo repetido é deduplicado em silêncio (200, 1 linha); `ingress_host` vem de `x-forwarded-host`
 *     (1º valor) e, sem ele, de `host`.
 */
import { Pool } from 'pg';
import { createApiClient, waitForBackend } from './helpers';
import { clienteApi, novoPool, UUID_RE } from './helpers/caracterizacaoL1';
import { headersPrestador, limparWorkersSinteticos, semearWorkerSintetico } from './helpers/caracterizacaoL5';
import { alocar, criarCandidato, criarCenario, hojeOp, limparB, mais } from './helpers/itinerario058bDb';
import { setWorkerStatusForTest } from './helpers/setWorkerStatusForTest';
import { staffAuth, type StaffAuth } from './helpers/staffAuth';
import { envelope } from '../fixtures/talentumPayload';
import { computeBodyHash } from '../../src/modules/integration/domain/TalentumInbox';
import { windowStart } from '../../src/modules/case/infrastructure/WorkerItineraryReader';

const api = clienteApi();
const apiTalentum = createApiClient();
const ITIN = '/api/workers/me/itinerary';
const WEBHOOK = '/api/webhooks/talentum/prescreening';
const RUN = Date.now().toString(36);

describe('R1 · provider · borda do prestador — rotas 481, 427, 447 (caracterização pela borda)', () => {
  let pool: Pool;
  let admin: StaffAuth;
  const ids: string[] = [];
  const novoWorker = async (): Promise<{ id: string; authUid: string }> => {
    const w = await semearWorkerSintetico(pool, 'crr1-');
    ids.push(w.id);
    return w;
  };

  beforeAll(async () => {
    pool = novoPool();
    await waitForBackend(api);
    admin = await staffAuth('crr1-pb-admin', 'admin', 'AR');
  });
  afterAll(async () => {
    await pool.query(`DELETE FROM talentum_webhook_inbox WHERE talentum_prescreening_id LIKE $1 OR talentum_prescreening_id = $2`, [`crr1-${RUN}-%`, `crr1-${RUN}`]);
    await pool.query(`UPDATE workers SET merged_into_id = NULL WHERE id = ANY($1::uuid[])`, [ids]);
    await limparWorkersSinteticos(pool, ids);
    await limparB(pool);
    await pool.end();
  });

  describe('481 GET /api/workers/me/itinerary', () => {
    it('401 `Authorization header required` sem token; LISTA: staff e conta sem ficha de prestador recebem 403 `Access denied`', async () => {
      const sem = await api.get(ITIN);
      expect([sem.status, sem.data]).toEqual([401, { success: false, error: 'Authorization header required' }]);
      for (const auth of [admin, headersPrestador('crr1-pb-fantasma')]) {
        const res = await api.get(ITIN, auth);
        expect([res.status, res.data]).toEqual([403, { success: false, error: 'Access denied', reason: 'Negado (sem recurso)' }]);
      }
    });

    it('200 com o envelope `{ worker_id, items: [], tombstones: [], cursor, full: true }` para prestador sem alocação; o cursor é o instante da leitura em base64', async () => {
      const w = await novoWorker();
      const antes = Date.now();
      const res = await api.get(ITIN, headersPrestador(w.authUid));
      expect(res.status).toBe(200);
      expect(Object.keys(res.data).sort()).toEqual(['cursor', 'full', 'items', 'tombstones', 'worker_id']);
      expect(res.data).toMatchObject({ worker_id: w.id, items: [], tombstones: [], full: true });
      const instante = Date.parse(Buffer.from(res.data.cursor, 'base64').toString('utf8'));
      expect(instante).toBeGreaterThanOrEqual(antes - 5000);
      expect(instante).toBeLessThanOrEqual(Date.now() + 5000);
    });

    it('200 com as ocorrências da alocação ACTIVE do prestador (janela [dia 1 do mês anterior, hoje+14]); o item NÃO traz id do paciente, só `patient_ref` opaco', async () => {
      const pool058 = novoPool();
      try {
        const cenario = await criarCenario(pool058, { providersNeeded: 1, faixas: 1 });
        const cand = await criarCandidato(pool058, cenario);
        const hoje = await hojeOp(pool058);
        await alocar(pool058, cenario.faixas[0], cand, await mais(pool058, hoje, -20));
        const authUid = (await pool058.query(`SELECT auth_uid FROM workers WHERE id = $1`, [cand.workerId])).rows[0].auth_uid as string;
        const res = await api.get(ITIN, headersPrestador(authUid));
        expect(res.status).toBe(200);
        expect(res.data.worker_id).toBe(cand.workerId);
        expect(res.data.items.length).toBeGreaterThan(0);
        const item = res.data.items[0];
        expect(Object.keys(item).sort()).toEqual([
          'address', 'assignment_id', 'country', 'ends_at', 'kind', 'neighborhood', 'occurrence_id', 'on_date', 'patient_first_name',
          'patient_point', 'patient_ref', 'seq', 'slot_id', 'starts_at',
        ]);
        expect(item).toMatchObject({ kind: 'REGULAR', patient_first_name: 'QA058', country: 'AR', slot_id: cenario.faixas[0] });
        expect(item.patient_ref).toMatch(UUID_RE);
        expect(JSON.stringify(res.data)).not.toContain(cenario.patientId);
        const fim = await mais(pool058, hoje, 14);
        for (const { on_date: dia } of res.data.items as Array<{ on_date: string }>) {
          expect(dia >= windowStart(hoje) && dia <= fim).toBe(true);
        }
      } finally {
        await pool058.end();
      }
    });

    it('LISTA: prestador DISABLED chega ao use case e responde 403 `{ code: "ACCOUNT_INACTIVE" }` (corpo sem `success`)', async () => {
      const w = await novoWorker();
      await setWorkerStatusForTest(pool, w.id, 'DISABLED');
      const res = await api.get(ITIN, headersPrestador(w.authUid));
      expect([res.status, res.data]).toEqual([403, { code: 'ACCOUNT_INACTIVE' }]);
    });
  });

  describe('427 POST /api/internal/workers/webhook', () => {
    it('401 `API key required` sem `x-api-key`; LISTA: com QUALQUER chave (e com ou sem token) 401 `Invalid credentials` na stack de teste; GET não existe (404)', async () => {
      const semChave = await api.post('/api/internal/workers/webhook', {});
      expect([semChave.status, semChave.data]).toEqual([401, { success: false, error: 'API key required' }]);
      const soToken = await api.post('/api/internal/workers/webhook', {}, admin);
      expect([soToken.status, soToken.data]).toEqual([401, { success: false, error: 'API key required' }]);
      for (const extra of [{}, admin.headers, headersPrestador('crr1-pb-fantasma').headers]) {
        const res = await api.post('/api/internal/workers/webhook', { evento: 'crr1' }, { headers: { 'x-api-key': 'crr1-chave-inexistente', ...extra } });
        expect([res.status, res.data]).toEqual([401, { success: false, error: 'Invalid credentials' }]);
      }
      const get = await api.get('/api/internal/workers/webhook', { headers: { 'x-api-key': 'crr1-chave-inexistente' } });
      expect([get.status, get.data]).toEqual([403, { error: 'Forbidden' }]);
    });
  });

  describe('447 POST /api/webhooks/talentum/prescreening', () => {
    const PSC = (n: string): string => `crr1-${RUN}-psc-${n}`;
    const PROF = (n: string): string => `crr1-${RUN}-prof-${n}`;
    const corpo = (n: string, subtype: 'INITIATED' | 'COMPLETED' = 'INITIATED') =>
      envelope({
        subtype,
        prescreening: { id: PSC(n), name: `Caso crr1 ${n}` },
        profile: { id: PROF(n), firstName: 'Prestador', lastName: 'Sintetico', email: `crr1-${RUN}-${n}@e2e.local`, phoneNumber: '+5491100009920' },
      });
    const inbox = async (n: string) =>
      (await pool.query(
        `SELECT state, attempts, action, subtype, status_label, talentum_profile_id, environment, ingress_host, payload_enc, body_hash
           FROM talentum_webhook_inbox WHERE talentum_prescreening_id = $1 ORDER BY received_at, id`, [PSC(n)])).rows;
    const espelho = async (n: string): Promise<number> =>
      (await pool.query(`SELECT 1 FROM talentum_prescreenings WHERE talentum_prescreening_id = $1`, [PSC(n)])).rowCount ?? 0;

    it('200 `{ received: true }` guarda UMA linha RECEIVED (environment `production`, ids e enums, corpo cifrado), 0 tentativas e NENHUM espelho; `x-forwarded-host` (1º valor) vira ingress_host', async () => {
      const payload = corpo('ack');
      const res = await apiTalentum.post(WEBHOOK, payload, { headers: { 'x-forwarded-host': 'crr1-hook.e2e.local, segundo.e2e.local' } });
      expect([res.status, res.data]).toEqual([200, { received: true }]);
      const linhas = await inbox('ack');
      expect(linhas).toHaveLength(1);
      expect(linhas[0]).toMatchObject({
        state: 'RECEIVED', attempts: 0, action: 'PRESCREENING_RESPONSE', subtype: 'INITIATED', talentum_profile_id: PROF('ack'),
        environment: 'production', ingress_host: 'crr1-hook.e2e.local',
      });
      expect(linhas[0].body_hash).toBe(computeBodyHash(payload));
      expect(String(linhas[0].payload_enc)).not.toContain('Sintetico');
      expect(await espelho('ack')).toBe(0);
    });

    it('sem `x-forwarded-host` o ingress_host é o `host` da chamada; o MESMO corpo 2x responde 200 nas duas e guarda 1 linha (LISTA: dedupe silencioso); corpo novo da mesma chave guarda outra', async () => {
      const payload = corpo('dup');
      const a = await apiTalentum.post(WEBHOOK, payload);
      const b = await apiTalentum.post(WEBHOOK, payload);
      expect([a.status, a.data, b.status, b.data]).toEqual([200, { received: true }, 200, { received: true }]);
      const linhas = await inbox('dup');
      expect(linhas).toHaveLength(1);
      expect(linhas[0].ingress_host).toBe(new URL(apiTalentum.defaults.baseURL as string).host);
      expect((await apiTalentum.post(WEBHOOK, corpo('dup', 'COMPLETED'))).status).toBe(200);
      expect((await inbox('dup')).map((l) => l.subtype)).toEqual(['INITIATED', 'COMPLETED']);
    });

    it('LISTA: `action` desconhecida é aceita (200, linha com ids nulos); `PRESCREENING` guarda por `data._id`; sem `X-Partner-Key` nada é recusado', async () => {
      const desconhecida = await apiTalentum.post(WEBHOOK, { action: `CRR1_${RUN}_DESCONHECIDA`, data: { qualquer: 'coisa' } });
      expect([desconhecida.status, desconhecida.data]).toEqual([200, { received: true }]);
      const linhas = await pool.query(`SELECT state, talentum_prescreening_id, talentum_profile_id FROM talentum_webhook_inbox WHERE action = $1`, [`CRR1_${RUN}_DESCONHECIDA`]);
      expect(linhas.rows).toEqual([{ state: 'RECEIVED', talentum_prescreening_id: null, talentum_profile_id: null }]);
      await pool.query(`DELETE FROM talentum_webhook_inbox WHERE action = $1`, [`CRR1_${RUN}_DESCONHECIDA`]);
      const criacao = await apiTalentum.post(WEBHOOK, { action: 'PRESCREENING', data: { _id: `crr1-${RUN}` } });
      expect([criacao.status, criacao.data]).toEqual([200, { received: true }]);
      const guardada = await pool.query(`SELECT action, talentum_profile_id, state FROM talentum_webhook_inbox WHERE talentum_prescreening_id = $1`, [`crr1-${RUN}`]);
      expect(guardada.rows).toEqual([{ action: 'PRESCREENING', talentum_profile_id: null, state: 'RECEIVED' }]);
    });

    it('400 `{ error: "Invalid payload" }` sem `action`, com `action` vazia, PRESCREENING_RESPONSE sem `profile.id` ou sem `prescreening.id`, PRESCREENING sem `_id`; nenhuma linha guardada', async () => {
      const antes = Number((await pool.query(`SELECT count(*) FROM talentum_webhook_inbox`)).rows[0].count);
      const ruins: unknown[] = [
        {}, { action: '' }, { action: 7 },
        { action: 'PRESCREENING_RESPONSE', data: { prescreening: { id: PSC('ruim') } } },
        { action: 'PRESCREENING_RESPONSE', data: { profile: { id: PROF('ruim') } } },
        { action: 'PRESCREENING_RESPONSE', data: { prescreening: { id: '  ' }, profile: { id: PROF('ruim') } } },
        { action: 'PRESCREENING', data: {} },
      ];
      for (const ruim of ruins) {
        const res = await apiTalentum.post(WEBHOOK, ruim);
        expect({ ruim, status: res.status, data: res.data }).toEqual({ ruim, status: 400, data: { error: 'Invalid payload' } });
      }
      expect(Number((await pool.query(`SELECT count(*) FROM talentum_webhook_inbox`)).rows[0].count)).toBe(antes);
    });
  });
});
