/**
 * Caracterização L4 (notification-service) — grupo ROTINAS INTERNAS (3 rotas; T280 nº 407, 417, 426; card #72, T283).
 *
 *   407 POST /api/internal/events/sweep        (Cloud Scheduler: varre domain_events pendentes)
 *   417 POST /api/internal/messaging/retention (Cloud Scheduler semanal: retenção de mensageria)
 *   426 GET  /api/internal/vertex-health       (sonda pós-deploy do Vertex AI)
 *
 * HTTP real contra a API da stack de teste + Postgres real. Efeitos para fora do T280:
 *   - 407: Pub/Sub, Cloud Tasks e Ana Care (espelho) — só alcançáveis por eventos `worker.mirror_requested`/`vacancy.created`; o teste usa
 *     APENAS `worker.registration_completed` (sem dependência externa) e um nome sem handler. Pub/Sub/Cloud Tasks ficam `enabled=false`
 *     em NODE_ENV=test. Prova de 0 saída: nenhuma linha em `messaging_outbox` depois do sweep e 0 chamada ao dublê do Periskope.
 *   - 417: nenhum (só SQL).
 *   - 426: Vertex AI [VERTEX], "sem porta, mitigada no CI": `vertexInterceptPreload.js` (docker-compose.test.yml) troca `GoogleAuth` e
 *     `global.fetch` para aiplatform.googleapis.com e devolve resposta sintética; `aiplatform.googleapis.com` também resolve para 127.0.0.1.
 *     NÃO muda código de produção para criar porta (é a T287). O 200 abaixo é a resposta do preload, não do Vertex.
 *
 * LISTA (comportamento gravado como está, sem conserto):
 *   - 407 devolve só `{ status:'ok', processed }`: evento SEM handler fica `failed` (e o contador `processed` não o conta) — o sweep
 *     "terminou ok" mesmo com tudo falho.
 *   - 407 varre TODOS os eventos pendentes (não só uma allowlist, ao contrário do `sweep-safe`), inclusive `vacancy.created`, que dispara
 *     convite por WhatsApp em produção. O teste não semeia esse tipo de evento de propósito.
 *   - 417 devolve 200 mesmo com `outboxDeleted` etc. zerados — contagem 0 não distingue "nada a podar" de "não podou".
 *   - 426 mascara um Vertex fora do ar como 503 `{ status:'error' }`; na stack de teste só o ramo 200 é alcançável (o preload nunca falha).
 *
 * Massa: sintética (helpers/seedMensageria), sem PII.
 */
import { clienteApi, novoPool, headersInternos } from './helpers/caracterizacaoL1';
import { startPeriskopeEnvioStub, type PeriskopeEnvioStub } from './helpers/periskopeEnvioStub';
import { seedTemplate, seedPrestador, limparMensageria } from './helpers/seedMensageria';

describe('L4 · rotinas internas — 3 rotas (caracterização pela borda)', () => {
  const api = clienteApi();
  const pool = novoPool();
  let stub: PeriskopeEnvioStub;

  beforeAll(async () => {
    stub = await startPeriskopeEnvioStub();
    await limparMensageria(pool);
  });
  afterAll(async () => {
    await limparMensageria(pool);
    await pool.query(`DELETE FROM domain_events WHERE event LIKE 'crl4.%' OR event = 'worker.registration_completed'`);
    await pool.query(`DELETE FROM rate_limit_counters WHERE key LIKE 'crl4:%'`);
    await stub.close();
    await pool.end();
  });
  beforeEach(() => stub.limpar());

  describe('T280 #407 — POST /api/internal/events/sweep', () => {
    beforeEach(async () => {
      await pool.query(`DELETE FROM domain_events WHERE event LIKE 'crl4.%' OR event = 'worker.registration_completed'`);
    });

    it('sem segredo → 403 { error: "Forbidden" }', async () => {
      const res = await api.post('/api/internal/events/sweep', {});
      expect(res.status).toBe(403);
      expect(res.data).toEqual({ error: 'Forbidden' });
    });

    it('sem pendência → 200 { status: "ok", processed: 0 }', async () => {
      const res = await api.post('/api/internal/events/sweep', {}, { headers: headersInternos });
      expect(res.status).toBe(200);
      expect(res.data).toEqual({ status: 'ok', processed: 0 });
    });

    it('varre só pendentes com mais de 5 min: com handler→processed; sem handler→failed (fora da contagem); recente→continua pending; 0 saída para fora', async () => {
      const ins = async (event: string, ago: string, payload: object = {}) =>
        (await pool.query<{ id: string }>(
          `INSERT INTO domain_events (event, payload, status, created_at) VALUES ($1, $2::jsonb, 'pending', NOW() - $3::interval) RETURNING id`,
          [event, JSON.stringify(payload), ago])).rows[0].id;
      const idOk = await ins('worker.registration_completed', '10 minutes', { workerId: '00000000-0000-4000-8000-0000000000aa' });
      const idSemHandler = await ins('crl4.sem_handler', '10 minutes');
      const idRecente = await ins('crl4.recente', '1 minute');
      const outboxAntes = Number((await pool.query(`SELECT count(*) FROM messaging_outbox`)).rows[0].count);

      const res = await api.post('/api/internal/events/sweep', {}, { headers: headersInternos });
      expect(res.status).toBe(200);
      expect(res.data).toEqual({ status: 'ok', processed: 1 });

      const st = async (id: string) => (await pool.query<{ status: string; error: string | null; processed_at: Date | null }>(
        `SELECT status, error, processed_at FROM domain_events WHERE id = $1`, [id])).rows[0];
      expect(await st(idOk)).toMatchObject({ status: 'processed', error: null });
      expect((await st(idOk)).processed_at).not.toBeNull();
      expect(await st(idSemHandler)).toMatchObject({ status: 'failed', error: 'No handler registered for event "crl4.sem_handler"' });
      expect(await st(idRecente)).toMatchObject({ status: 'pending', error: null });

      expect(Number((await pool.query(`SELECT count(*) FROM messaging_outbox`)).rows[0].count)).toBe(outboxAntes);
      expect(stub.calls).toHaveLength(0);
    });

    it('segunda varredura: o que já está processed/failed não é revisitado → processed 0', async () => {
      const res = await api.post('/api/internal/events/sweep', {}, { headers: headersInternos });
      expect(res.status).toBe(200);
      expect(res.data).toEqual({ status: 'ok', processed: 0 });
    });
  });

  describe('T280 #417 — POST /api/internal/messaging/retention', () => {
    const CHAVES = ['outboxDeleted', 'bulkDeleted', 'tokensDeleted', 'talentumInboxPayloadsCleared', 'talentumInboxDeleted', 'rateLimitCountersDeleted', 'reguaInstancesDeleted', 'reguaDeclineReasonsDeleted', 'status'];

    beforeAll(async () => {
      // Zera o que a retenção poda (régua inclusive, DF-23: contadores exatos), para os contadores serem exatos mesmo num banco com resto de outras suítes.
      await pool.query(`DELETE FROM messaging_outbox WHERE status IN ('sent','failed')`);
      await pool.query(`DELETE FROM whatsapp_bulk_dispatch_logs WHERE dispatched_at < NOW() - INTERVAL '365 days'`);
      await pool.query(`DELETE FROM messaging_variable_tokens WHERE expires_at < NOW()`);
      await pool.query(`DELETE FROM rate_limit_counters WHERE reset_at < NOW()`);
      await pool.query(`DELETE FROM regua_instances WHERE ended_at < NOW() - INTERVAL '90 days'`);
      await pool.query(`DELETE FROM invite_decline_reasons WHERE answered_at < NOW() - INTERVAL '90 days'`);
    });

    it('sem segredo → 403 { error: "Forbidden" }', async () => {
      const res = await api.post('/api/internal/messaging/retention', {});
      expect(res.status).toBe(403);
      expect(res.data).toEqual({ error: 'Forbidden' });
    });

    it('nada a podar → 200 com os 8 contadores em 0 (LISTA: 0 não distingue "nada a podar" de "não podou")', async () => {
      const res = await api.post('/api/internal/messaging/retention', {}, { headers: headersInternos });
      expect(res.status).toBe(200);
      expect(Object.keys(res.data).sort()).toEqual([...CHAVES].sort());
      expect(res.data).toEqual({
        status: 'ok', outboxDeleted: 0, bulkDeleted: 0, tokensDeleted: 0,
        talentumInboxPayloadsCleared: 0, talentumInboxDeleted: 0, rateLimitCountersDeleted: 0,
        reguaInstancesDeleted: 0, reguaDeclineReasonsDeleted: 0,
      });
    });

    it('poda só o vencido: outbox sent/failed >90d, log >365d, token expirado, contador de rate-limit vencido; mantém o recente e o pending antigo', async () => {
      await seedTemplate(pool, 'crl4_ret');
      const w = await seedPrestador(pool, 'r417');
      const ob = async (status: string, processedAgo: string) =>
        (await pool.query<{ id: string }>(
          `INSERT INTO messaging_outbox (worker_id, template_slug, status, processed_at) VALUES ($1, 'crl4_ret', $2, NOW() - $3::interval) RETURNING id`,
          [w.id, status, processedAgo])).rows[0].id;
      const idSentVelho = await ob('sent', '100 days');
      const idFailedVelho = await ob('failed', '100 days');
      const idSentNovo = await ob('sent', '10 days');
      const idPendingVelho = (await pool.query<{ id: string }>(
        `INSERT INTO messaging_outbox (worker_id, template_slug, status, created_at) VALUES ($1, 'crl4_ret', 'pending', NOW() - INTERVAL '100 days') RETURNING id`, [w.id])).rows[0].id;
      await pool.query(
        `INSERT INTO whatsapp_bulk_dispatch_logs (worker_id, triggered_by, template_slug, status, dispatched_at) VALUES
           ($1, 'crl4', 'crl4_ret', 'sent', NOW() - INTERVAL '400 days'), ($1, 'crl4', 'crl4_ret', 'sent', NOW() - INTERVAL '10 days')`, [w.id]);
      await pool.query(
        `INSERT INTO messaging_variable_tokens (token, field_name, worker_id, expires_at) VALUES
           ('crl4-tok-vencido', 'x', $1, NOW() - INTERVAL '2 days'), ('crl4-tok-vivo', 'x', $1, NOW() + INTERVAL '2 days')`, [w.id]);
      await pool.query(
        `INSERT INTO rate_limit_counters (key, hits, reset_at) VALUES ('crl4:vencido', 3, NOW() - INTERVAL '1 hour'), ('crl4:vivo', 1, NOW() + INTERVAL '1 hour')`);

      const res = await api.post('/api/internal/messaging/retention', {}, { headers: headersInternos });
      expect(res.status).toBe(200);
      expect(res.data).toEqual({
        status: 'ok', outboxDeleted: 2, bulkDeleted: 1, tokensDeleted: 1,
        talentumInboxPayloadsCleared: 0, talentumInboxDeleted: 0, rateLimitCountersDeleted: 1,
        reguaInstancesDeleted: 0, reguaDeclineReasonsDeleted: 0,
      });

      const ids = (await pool.query<{ id: string }>(`SELECT id FROM messaging_outbox WHERE id = ANY($1::uuid[])`, [[idSentVelho, idFailedVelho, idSentNovo, idPendingVelho]])).rows.map((r) => r.id);
      expect(ids.sort()).toEqual([idSentNovo, idPendingVelho].sort());
      expect((await pool.query(`SELECT count(*)::int AS n FROM whatsapp_bulk_dispatch_logs WHERE worker_id = $1`, [w.id])).rows[0].n).toBe(1);
      expect((await pool.query(`SELECT token FROM messaging_variable_tokens WHERE worker_id = $1`, [w.id])).rows).toEqual([{ token: 'crl4-tok-vivo' }]);
      expect((await pool.query(`SELECT key FROM rate_limit_counters WHERE key LIKE 'crl4:%'`)).rows).toEqual([{ key: 'crl4:vivo' }]);
      expect(stub.calls).toHaveLength(0);
    });
  });

  describe('T280 #426 — GET /api/internal/vertex-health', () => {
    it('com segredo → 200 { status:"ok", model, ms } — resposta do preload do Vertex (nada chega ao Vertex real)', async () => {
      const res = await api.get('/api/internal/vertex-health', { headers: headersInternos });
      expect(res.status).toBe(200);
      expect(Object.keys(res.data).sort()).toEqual(['model', 'ms', 'status']);
      expect(res.data.status).toBe('ok');
      expect(typeof res.data.model).toBe('string');
      expect(res.data.model).not.toBe('');
      expect(typeof res.data.ms).toBe('number');
    });

    it('Bearer que não é OIDC válido do Google (e sem segredo) → 403 { error: "Forbidden" }', async () => {
      const res = await api.get('/api/internal/vertex-health', { headers: { Authorization: 'Bearer nao-e-oidc' } });
      expect(res.status).toBe(403);
      expect(res.data).toEqual({ error: 'Forbidden' });
    });

    it('sem credencial → 403 { error: "Forbidden" }', async () => {
      const res = await api.get('/api/internal/vertex-health');
      expect(res.status).toBe(403);
      expect(res.data).toEqual({ error: 'Forbidden' });
    });
  });
});
