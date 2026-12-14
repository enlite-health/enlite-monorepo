/**
 * Caracterização L4 (notification-service) — grupo OUTBOX (3 rotas; T280 nº 418, 419, 420; card #72, T283).
 *
 *   418 POST /api/internal/outbox/process        (Pub/Sub push, envelope base64 { outboxId })
 *   419 POST /api/internal/outbox/process-paced  (Cloud Tasks, corpo { outboxId })
 *   420 POST /api/internal/outbox/sweep          (Cloud Scheduler, sem corpo)
 *
 * HTTP real contra a API da stack de teste + Postgres real. Efeito para fora = WhatsApp [WA] (e KMS, neutralizado por NODE_ENV=test).
 * Prova de 0 envio real, em duas camadas: (1) o canal `periskope` da API aponta para o dublê local (`periskopeEnvioStub`, PERISKOPE_BASE_URL do
 * docker-compose.test.yml) — `stub.envios()` conta o que SAIRIA; (2) o canal `twilio` não tem credencial na stack e falha fechado
 * ("Twilio service not configured"), e `api.twilio.com` resolve para 127.0.0.1 (extra_hosts). Nada sai da máquina.
 *
 * LISTA (comportamento gravado como está, sem conserto):
 *   - 418 com outboxId que não é UUID → 500 `Internal server error` (o SQL estoura em `invalid input syntax for type uuid`); 419 devolve
 *     500 com corpo `{ success:false }` no mesmo caso. Entrada inválida vira 500, não 400.
 *   - 418/419 com id inexistente → 200 (no-op silencioso): o gatilho (Pub/Sub/Cloud Tasks) considera entregue um id que nunca existiu.
 *   - Prestador no canal `twilio` sem credencial: a linha volta para `pending` com `attempts=1` e o texto do erro; o 200 da rota não
 *     diz que nada foi enviado (o corpo de 418/419 é igual para "enviou" e "não conseguiu").
 *   - 420 `/outbox/sweep` só devolve `{ status:'ok' }`: não informa quantas linhas pegou.
 *
 * Massa: sintética (helpers/seedMensageria), sem PII. Slug `crl4_*`.
 */
import { clienteApi, novoPool, headersInternos, UUID_INEXISTENTE } from './helpers/caracterizacaoL1';
import { startPeriskopeEnvioStub, type PeriskopeEnvioStub } from './helpers/periskopeEnvioStub';
import { seedTemplate, seedPrestador, seedOutbox, seedOptOut, limparMensageria } from './helpers/seedMensageria';

const SLUG = 'crl4_outbox_t';

const envelope = (outboxId?: string) => ({
  message: { data: Buffer.from(JSON.stringify(outboxId ? { outboxId } : {})).toString('base64'), messageId: 'crl4-m1' },
  subscription: 'projects/test/subscriptions/crl4',
});

describe('L4 · outbox — 3 rotas (caracterização pela borda)', () => {
  const api = clienteApi();
  const pool = novoPool();
  let stub: PeriskopeEnvioStub;

  beforeAll(async () => {
    stub = await startPeriskopeEnvioStub();
    await limparMensageria(pool);
    await seedTemplate(pool, SLUG);
  });
  afterAll(async () => {
    await limparMensageria(pool);
    await stub.close();
    await pool.end();
  });
  beforeEach(() => stub.limpar());

  const linha = async (id: string) =>
    (await pool.query<{ status: string; attempts: number; error: string | null; twilio_sid: string | null; channel: string }>(
      `SELECT status, attempts, error, twilio_sid, channel FROM messaging_outbox WHERE id = $1`, [id])).rows[0];

  describe('T280 #418 — POST /api/internal/outbox/process', () => {
    it('sem segredo → 403 { error: "Forbidden" } e nada enviado', async () => {
      const res = await api.post('/api/internal/outbox/process', envelope(UUID_INEXISTENTE));
      expect(res.status).toBe(403);
      expect(res.data).toEqual({ error: 'Forbidden' });
      expect(stub.calls).toHaveLength(0);
    });

    it('envelope sem outboxId → 400 { error: "Missing outboxId in Pub/Sub message" }', async () => {
      const res = await api.post('/api/internal/outbox/process', envelope(), { headers: headersInternos });
      expect(res.status).toBe(400);
      expect(res.data).toEqual({ error: 'Missing outboxId in Pub/Sub message' });
    });

    it('corpo vazio ({}) → o mesmo 400', async () => {
      const res = await api.post('/api/internal/outbox/process', {}, { headers: headersInternos });
      expect(res.status).toBe(400);
      expect(res.data).toEqual({ error: 'Missing outboxId in Pub/Sub message' });
    });

    it('id inexistente → 200 { status: "ok" } (no-op silencioso, 0 envio)', async () => {
      const res = await api.post('/api/internal/outbox/process', envelope(UUID_INEXISTENTE), { headers: headersInternos });
      expect(res.status).toBe(200);
      expect(res.data).toEqual({ status: 'ok' });
      expect(stub.calls).toHaveLength(0);
    });

    it('id que não é UUID → 500 { error: "Internal server error" } (LISTA: entrada inválida vira 500)', async () => {
      const res = await api.post('/api/internal/outbox/process', envelope('nao-e-uuid'), { headers: headersInternos });
      expect(res.status).toBe(500);
      expect(res.data).toEqual({ error: 'Internal server error' });
    });

    it('prestador periskope → 200, linha vira sent (attempts=1, sid do dublê, canal periskope), 1 envio no dublê e 1 log source=outbox', async () => {
      const w = await seedPrestador(pool, 'o418-ok');
      const id = await seedOutbox(pool, { workerId: w.id, slug: SLUG });
      const res = await api.post('/api/internal/outbox/process', envelope(id), { headers: headersInternos });
      expect(res.status).toBe(200);
      expect(res.data).toEqual({ status: 'ok' });

      expect(await linha(id)).toEqual({ status: 'sent', attempts: 1, error: null, twilio_sid: expect.stringMatching(/^stub-\d+$/), channel: 'periskope' });
      expect(stub.envios()).toHaveLength(1);
      expect(JSON.parse(stub.envios()[0].body)).toEqual({ chat_id: `${w.phone!.replace('+', '')}@c.us`, message: 'Hola Prestador, tenemos una novedad para vos.' });
      const log = await pool.query(`SELECT status, source, template_slug FROM whatsapp_bulk_dispatch_logs WHERE worker_id = $1`, [w.id]);
      expect(log.rows).toEqual([{ status: 'sent', source: 'outbox', template_slug: SLUG }]);
    });

    it('reprocessar a mesma linha já enviada → 200 e NENHUM novo envio (a reserva só pega status=pending)', async () => {
      const w = await seedPrestador(pool, 'o418-dup');
      const id = await seedOutbox(pool, { workerId: w.id, slug: SLUG });
      await api.post('/api/internal/outbox/process', envelope(id), { headers: headersInternos });
      expect(stub.envios()).toHaveLength(1);
      const res = await api.post('/api/internal/outbox/process', envelope(id), { headers: headersInternos });
      expect(res.status).toBe(200);
      expect(stub.envios()).toHaveLength(1);
      expect((await linha(id)).status).toBe('sent');
    });

    it('prestador is_test → 200, linha suppressed "suppressed: is_test fixture", 0 envio', async () => {
      const w = await seedPrestador(pool, 'o418-test', { isTest: true });
      const id = await seedOutbox(pool, { workerId: w.id, slug: SLUG });
      const res = await api.post('/api/internal/outbox/process', envelope(id), { headers: headersInternos });
      expect(res.status).toBe(200);
      expect(await linha(id)).toMatchObject({ status: 'suppressed', error: 'suppressed: is_test fixture' });
      expect(stub.calls).toHaveLength(0);
    });

    it('prestador em opt-out → 200, linha suppressed "suppressed: worker opted out", 0 envio', async () => {
      const w = await seedPrestador(pool, 'o418-optout');
      await seedOptOut(pool, w.id, w.phone!);
      const id = await seedOutbox(pool, { workerId: w.id, slug: SLUG });
      const res = await api.post('/api/internal/outbox/process', envelope(id), { headers: headersInternos });
      expect(res.status).toBe(200);
      expect(await linha(id)).toMatchObject({ status: 'suppressed', error: 'suppressed: worker opted out' });
      expect(stub.calls).toHaveLength(0);
    });

    it('prestador sem telefone → 200, linha failed "Worker sem telefone cadastrado", 0 envio', async () => {
      const w = await seedPrestador(pool, 'o418-nophone', { phone: null });
      const id = await seedOutbox(pool, { workerId: w.id, slug: SLUG });
      const res = await api.post('/api/internal/outbox/process', envelope(id), { headers: headersInternos });
      expect(res.status).toBe(200);
      expect(await linha(id)).toMatchObject({ status: 'failed', attempts: 1, error: 'Worker sem telefone cadastrado' });
      expect(stub.calls).toHaveLength(0);
    });

    it('prestador no canal twilio (sem credencial na stack) → 200, linha volta a pending com attempts=1 e erro "Twilio service not configured…", 0 chamada ao Periskope', async () => {
      const w = await seedPrestador(pool, 'o418-twilio', { canal: 'twilio' });
      const id = await seedOutbox(pool, { workerId: w.id, slug: SLUG });
      const res = await api.post('/api/internal/outbox/process', envelope(id), { headers: headersInternos });
      expect(res.status).toBe(200);
      expect(res.data).toEqual({ status: 'ok' });
      const l = await linha(id);
      expect(l.status).toBe('pending');
      expect(l.attempts).toBe(1);
      expect(l.error).toMatch(/^Twilio service not configured/);
      expect(l.twilio_sid).toBeNull();
      expect(stub.calls).toHaveLength(0);
    });
  });

  describe('T280 #419 — POST /api/internal/outbox/process-paced', () => {
    it('sem segredo → 403 { error: "Forbidden" }', async () => {
      const res = await api.post('/api/internal/outbox/process-paced', { outboxId: UUID_INEXISTENTE });
      expect(res.status).toBe(403);
      expect(res.data).toEqual({ error: 'Forbidden' });
    });

    it('sem outboxId → 400 { error: "Missing outboxId" }', async () => {
      const res = await api.post('/api/internal/outbox/process-paced', {}, { headers: headersInternos });
      expect(res.status).toBe(400);
      expect(res.data).toEqual({ error: 'Missing outboxId' });
    });

    it('id inexistente → 200 { success: true, outboxId } (no-op silencioso, 0 envio)', async () => {
      const res = await api.post('/api/internal/outbox/process-paced', { outboxId: UUID_INEXISTENTE }, { headers: headersInternos });
      expect(res.status).toBe(200);
      expect(res.data).toEqual({ success: true, outboxId: UUID_INEXISTENTE });
      expect(stub.calls).toHaveLength(0);
    });

    it('id que não é UUID → 500 { success: false, error: "Internal server error" } (LISTA)', async () => {
      const res = await api.post('/api/internal/outbox/process-paced', { outboxId: 'nao-e-uuid' }, { headers: headersInternos });
      expect(res.status).toBe(500);
      expect(res.data).toEqual({ success: false, error: 'Internal server error' });
    });

    it('prestador periskope → 200 { success, outboxId }, linha sent, 1 envio no dublê', async () => {
      const w = await seedPrestador(pool, 'o419-ok');
      const id = await seedOutbox(pool, { workerId: w.id, slug: SLUG });
      const res = await api.post('/api/internal/outbox/process-paced', { outboxId: id }, { headers: headersInternos });
      expect(res.status).toBe(200);
      expect(res.data).toEqual({ success: true, outboxId: id });
      expect(await linha(id)).toMatchObject({ status: 'sent', attempts: 1, channel: 'periskope' });
      expect(stub.envios()).toHaveLength(1);
    });

    it('prestador em opt-out → 200 com o MESMO corpo de sucesso, linha suppressed, 0 envio', async () => {
      const w = await seedPrestador(pool, 'o419-optout');
      await seedOptOut(pool, w.id, w.phone!);
      const id = await seedOutbox(pool, { workerId: w.id, slug: SLUG });
      const res = await api.post('/api/internal/outbox/process-paced', { outboxId: id }, { headers: headersInternos });
      expect(res.status).toBe(200);
      expect(res.data).toEqual({ success: true, outboxId: id });
      expect(await linha(id)).toMatchObject({ status: 'suppressed', error: 'suppressed: worker opted out' });
      expect(stub.calls).toHaveLength(0);
    });
  });

  describe('T280 #420 — POST /api/internal/outbox/sweep', () => {
    it('sem segredo → 403 { error: "Forbidden" }', async () => {
      const res = await api.post('/api/internal/outbox/sweep', {});
      expect(res.status).toBe(403);
      expect(res.data).toEqual({ error: 'Forbidden' });
    });

    it('banco sem pendência → 200 { status: "ok" } e 0 envio', async () => {
      const res = await api.post('/api/internal/outbox/sweep', {}, { headers: headersInternos });
      expect(res.status).toBe(200);
      expect(res.data).toEqual({ status: 'ok' });
      expect(stub.calls).toHaveLength(0);
    });

    it('pega só o que passou da carência de 15 min: velha→sent (1 envio); recente→continua pending; >7 dias→failed "auto-failed"; is_test velha→suppressed', async () => {
      const wOk = await seedPrestador(pool, 'o420-ok');
      const wRecente = await seedPrestador(pool, 'o420-recente');
      const wVelha = await seedPrestador(pool, 'o420-velha');
      const wTest = await seedPrestador(pool, 'o420-test', { isTest: true });
      const idOk = await seedOutbox(pool, { workerId: wOk.id, slug: SLUG, createdAgo: '20 minutes' });
      const idRecente = await seedOutbox(pool, { workerId: wRecente.id, slug: SLUG, createdAgo: '5 minutes' });
      const idVelha = await seedOutbox(pool, { workerId: wVelha.id, slug: SLUG, createdAgo: '8 days' });
      const idTest = await seedOutbox(pool, { workerId: wTest.id, slug: SLUG, createdAgo: '30 minutes' });

      const res = await api.post('/api/internal/outbox/sweep', {}, { headers: headersInternos });
      expect(res.status).toBe(200);
      expect(res.data).toEqual({ status: 'ok' });

      expect(await linha(idOk)).toMatchObject({ status: 'sent', attempts: 1, channel: 'periskope' });
      expect(await linha(idRecente)).toMatchObject({ status: 'pending', attempts: 0 });
      expect(await linha(idVelha)).toMatchObject({ status: 'failed', error: 'auto-failed: pending exceeded 7 days' });
      expect(await linha(idTest)).toMatchObject({ status: 'suppressed', error: 'suppressed: is_test fixture' });
      expect(stub.envios()).toHaveLength(1);
      expect(stub.calls).toHaveLength(1);
    }, 30000);

    it('linha presa em "sending" há mais de 10 min → failed (desfecho desconhecido), 0 reenvio', async () => {
      const w = await seedPrestador(pool, 'o420-presa');
      const id = await seedOutbox(pool, { workerId: w.id, slug: SLUG, status: 'sending' });
      await pool.query(`UPDATE messaging_outbox SET processed_at = NOW() - INTERVAL '11 minutes' WHERE id = $1`, [id]);
      const res = await api.post('/api/internal/outbox/sweep', {}, { headers: headersInternos });
      expect(res.status).toBe(200);
      expect(await linha(id)).toMatchObject({ status: 'failed', error: 'unknown outcome: crash during send' });
      expect(stub.calls).toHaveLength(0);
    });
  });
});
