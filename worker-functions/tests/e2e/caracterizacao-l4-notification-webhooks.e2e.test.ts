/**
 * Caracterização L4 (notification-service) — grupo WEBHOOKS DE ENTRADA (6 rotas; T280 nº 441, 443, 444, 445, 446, 450; card #72, T283).
 *
 *   441 POST /api/webhooks-test/periskope/inbound   446 POST /api/webhooks/periskope/inbound   (mesmo handler; assinatura HMAC)
 *   443 POST /api/webhooks-test/twilio/inbound      (InboundWhatsAppController; opt-out por texto)
 *   444 POST /api/webhooks-test/twilio/status       450 POST /api/webhooks/twilio/status        (mesmo handler; callback de entrega)
 *   445 POST /api/webhooks/chatwoot/mirror          (espelho Chatwoot → nota no Periskope)
 *
 * HTTP real contra a API da stack de teste + Postgres real. Efeitos para fora do T280 e como ficam fechados na stack:
 *   - 443 [WA] handover e [CHATWOOT] espelho: só saem com PERISKOPE_HANDOVER_ENABLED=true / CHATWOOT_INBOUND_MIRROR_ENABLED=true; a stack
 *     NÃO liga nenhuma (e o Twilio não tem credencial). Caso "mensagem de prestador no canal twilio" prova: 0 requisição ao dublê do Periskope.
 *   - 445 [PERISKOPE_NOTE]: com PERISKOPE_NOTE_MIRROR_ENABLED≠true devolve 200 vazio antes de qualquer chamada; o ramo que posta a nota
 *     (`POST /note/create`) exige PERISKOPE_NOTE_MIRROR_ENABLED + PERISKOPE_NOTE_AUTHOR, ausentes da stack → NÃO alcançável aqui (fica sem teste).
 *   - 441/446/444/450: sem efeito para fora (só banco).
 * Prova de 0 saída: `stub.calls` (dublê do Periskope em PERISKOPE_BASE_URL) fica vazio em todos os casos deste arquivo.
 *
 * Stack: 441/446 só existem com `PERISKOPE_WEBHOOK_ENABLED=true` (bootstrap/startServer.ts); o docker-compose.test.yml passou a ligar a flag e a
 * declarar um segredo FALSO (`whsec-e2e-only`) — a assinatura HMAC-SHA256 do corpo cru é a do código de produção.
 *
 * LISTA (comportamento gravado como está, sem conserto):
 *   - 444/450 e 443: na stack de teste a assinatura do Twilio é PULADA (sem TWILIO_STATUS_CALLBACK_URL/TWILIO_INBOUND_WEBHOOK_URL + TWILIO_AUTH_TOKEN),
 *     então qualquer chamador anônimo reescreve `delivery_status` e dispara opt-out. Em prd as variáveis existem (backend-prd.yml); aqui fica gravado o que a stack faz.
 *   - 444/450 respondem 200 vazio até para payload inválido (sem MessageSid/MessageStatus) — o Twilio nunca vê erro, a falha só aparece no log.
 *   - 444/450: 2 entregas `failed`/`undelivered` do mesmo prestador (contando logs, não callbacks) criam `messaging_opt_out` (reason `undelivered_cap`,
 *     source `twilio_status_auto`) — efeito de cadastro disparado por um webhook.
 *   - 446/441: `message.ack.updated` com `ack` fora do mapa (-1,1..5) é ignorado em silêncio, 200.
 *   - 445: com o espelho desligado responde 200 para QUALQUER corpo, inclusive vazio.
 *
 * Massa: sintética (helpers/seedMensageria), telefones 549110…, sem PII.
 */
import { createHmac } from 'crypto';
import { clienteApi, novoPool } from './helpers/caracterizacaoL1';
import { startPeriskopeEnvioStub, type PeriskopeEnvioStub } from './helpers/periskopeEnvioStub';
import { seedTemplate, seedPrestador, seedOutbox, seedLogDisparo, limparMensageria } from './helpers/seedMensageria';

const SEGREDO = process.env.PERISKOPE_WEBHOOK_SECRET || 'whsec-e2e-only';
const SLUG = 'crl4_wh_t';
const form = (o: Record<string, string>) => new URLSearchParams(o).toString();
const FORM = { headers: { 'Content-Type': 'application/x-www-form-urlencoded' } };

describe('L4 · webhooks de entrada — 6 rotas (caracterização pela borda)', () => {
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
  afterEach(() => expect(stub.calls).toHaveLength(0)); // 0 saída para fora em TODO caso do arquivo

  const optOut = async (workerId: string) =>
    (await pool.query(`SELECT reason, source, opted_in_at FROM messaging_opt_out WHERE worker_id = $1`, [workerId])).rows;
  const statusOutbox = async (id: string) =>
    (await pool.query<{ delivery_status: string | null }>(`SELECT delivery_status FROM messaging_outbox WHERE id = $1`, [id])).rows[0].delivery_status;
  const statusLog = async (id: string) =>
    (await pool.query<{ delivery_status: string | null; error_message: string | null }>(
      `SELECT delivery_status, error_message FROM whatsapp_bulk_dispatch_logs WHERE id = $1`, [id])).rows[0];

  // ───────────────────────── Twilio status (444 e 450 = mesmo handler) ─────────────────────────
  const casosTwilioStatus = (prefixo: string, tag: string) => {
    const url = `${prefixo}/twilio/status`;

    it('sem MessageSid/MessageStatus → 200 de corpo vazio e NENHUM efeito (LISTA: payload inválido não vira erro)', async () => {
      const w = await seedPrestador(pool, `${tag}-inv`);
      const logId = await seedLogDisparo(pool, { workerId: w.id, slug: SLUG, twilioSid: `SM${tag}inv` });
      const res = await api.post(url, form({ foo: 'bar' }), FORM);
      expect(res.status).toBe(200);
      expect(res.data).toBe('');
      expect((await statusLog(logId)).delivery_status).toBeNull();
    });

    it('corpo JSON vazio ({}) → 200 vazio', async () => {
      const res = await api.post(url, {});
      expect(res.status).toBe(200);
      expect(res.data).toBe('');
    });

    it('SID conhecido + MessageStatus=delivered → 200 vazio; grava delivery_status no log E no outbox com o mesmo SID; outro SID não muda', async () => {
      const w = await seedPrestador(pool, `${tag}-ok`);
      const sid = `SM${tag}ok`;
      const logId = await seedLogDisparo(pool, { workerId: w.id, slug: SLUG, twilioSid: sid });
      const outId = await seedOutbox(pool, { workerId: w.id, slug: SLUG, status: 'sent', twilioSid: sid });
      const outroLog = await seedLogDisparo(pool, { workerId: w.id, slug: SLUG, twilioSid: `SM${tag}outro` });

      const res = await api.post(url, form({ MessageSid: sid, MessageStatus: 'delivered' }), FORM);
      expect(res.status).toBe(200);
      expect(res.data).toBe('');
      expect(await statusLog(logId)).toEqual({ delivery_status: 'delivered', error_message: null });
      expect(await statusOutbox(outId)).toBe('delivered');
      expect((await statusLog(outroLog)).delivery_status).toBeNull();
    });

    it('SID que não existe → 200 vazio e nenhuma linha criada', async () => {
      const antes = Number((await pool.query(`SELECT count(*) FROM whatsapp_bulk_dispatch_logs`)).rows[0].count);
      const res = await api.post(url, form({ MessageSid: `SM${tag}fantasma`, MessageStatus: 'read' }), FORM);
      expect(res.status).toBe(200);
      expect(Number((await pool.query(`SELECT count(*) FROM whatsapp_bulk_dispatch_logs`)).rows[0].count)).toBe(antes);
    });

    it('undelivered + ErrorCode → grava delivery_status e o ErrorCode em error_message do log (1 falha só: sem opt-out)', async () => {
      const w = await seedPrestador(pool, `${tag}-err`);
      const sid = `SM${tag}err`;
      const logId = await seedLogDisparo(pool, { workerId: w.id, slug: SLUG, twilioSid: sid });
      const res = await api.post(url, form({ MessageSid: sid, MessageStatus: 'undelivered', ErrorCode: '63016' }), FORM);
      expect(res.status).toBe(200);
      expect(await statusLog(logId)).toEqual({ delivery_status: 'undelivered', error_message: '63016' });
      expect(await optOut(w.id)).toEqual([]);
    });

    it('2 logs do mesmo prestador em failed → o 2º callback cria messaging_opt_out (undelivered_cap / twilio_status_auto) — LISTA', async () => {
      const w = await seedPrestador(pool, `${tag}-cap`);
      const sidA = `SM${tag}capA`;
      const sidB = `SM${tag}capB`;
      await seedLogDisparo(pool, { workerId: w.id, slug: SLUG, twilioSid: sidA });
      await seedLogDisparo(pool, { workerId: w.id, slug: SLUG, twilioSid: sidB });

      await api.post(url, form({ MessageSid: sidA, MessageStatus: 'failed' }), FORM);
      expect(await optOut(w.id)).toEqual([]);
      const res = await api.post(url, form({ MessageSid: sidB, MessageStatus: 'failed' }), FORM);
      expect(res.status).toBe(200);
      expect(await optOut(w.id)).toEqual([{ reason: 'undelivered_cap', source: 'twilio_status_auto', opted_in_at: null }]);
    });

    it('63049 (Meta per-person limit) never counts: 3 refusals + 1 real failure do not block; the 2nd real failure does', async () => {
      const w = await seedPrestador(pool, `${tag}-meta`);
      const send = async (n: string, code: string) => {
        const sid = `SM${tag}meta${n}`;
        await seedLogDisparo(pool, { workerId: w.id, slug: SLUG, twilioSid: sid });
        const res = await api.post(url, form({ MessageSid: sid, MessageStatus: 'undelivered', ErrorCode: code }), FORM);
        expect(res.status).toBe(200);
      };

      await send('1', '63049');
      await send('2', '63049');
      await send('3', '63049');
      await send('4', '63024');
      expect(await optOut(w.id)).toEqual([]);

      await send('5', '63024');
      expect(await optOut(w.id)).toEqual([{ reason: 'undelivered_cap', source: 'twilio_status_auto', opted_in_at: null }]);
    });
  };

  describe('T280 #450 — POST /api/webhooks/twilio/status', () => casosTwilioStatus('/api/webhooks', 't450'));
  describe('T280 #444 — POST /api/webhooks-test/twilio/status', () => casosTwilioStatus('/api/webhooks-test', 't444'));

  // ───────────────────────── Twilio inbound (443) ─────────────────────────
  describe('T280 #443 — POST /api/webhooks-test/twilio/inbound', () => {
    const url = '/api/webhooks-test/twilio/inbound';

    it('mensagem comum de número desconhecido → 200 vazio, nada gravado', async () => {
      const antes = Number((await pool.query(`SELECT count(*) FROM messaging_opt_out`)).rows[0].count);
      const res = await api.post(url, form({ From: 'whatsapp:+5491100090001', Body: 'hola, buen día' }), FORM);
      expect(res.status).toBe(200);
      expect(res.data).toBe('');
      expect(Number((await pool.query(`SELECT count(*) FROM messaging_opt_out`)).rows[0].count)).toBe(antes);
    });

    it('palavra de opt-out ("STOP") de prestador conhecido → 200 vazio e cria messaging_opt_out (user_request / whatsapp_inbound)', async () => {
      const w = await seedPrestador(pool, 't443-stop', { phone: '+5491100090002' });
      const res = await api.post(url, form({ From: 'whatsapp:+5491100090002', Body: ' STOP ' }), FORM);
      expect(res.status).toBe(200);
      expect(res.data).toBe('');
      expect(await optOut(w.id)).toEqual([{ reason: 'user_request', source: 'whatsapp_inbound', opted_in_at: null }]);
    });

    it('frase de opt-out ("no me escriban más") com acento e caixa → também registra opt-out', async () => {
      const w = await seedPrestador(pool, 't443-frase', { phone: '+5491100090003' });
      await api.post(url, form({ From: 'whatsapp:+5491100090003', Body: 'Por favor NO ME ESCRIBAN más' }), FORM);
      expect((await optOut(w.id)).length).toBe(1);
    });

    it('opt-out de número desconhecido → 200 vazio e nenhuma linha criada', async () => {
      const antes = Number((await pool.query(`SELECT count(*) FROM messaging_opt_out`)).rows[0].count);
      const res = await api.post(url, form({ From: 'whatsapp:+5491100090004', Body: 'baja' }), FORM);
      expect(res.status).toBe(200);
      expect(Number((await pool.query(`SELECT count(*) FROM messaging_opt_out`)).rows[0].count)).toBe(antes);
    });

    it('ButtonPayload "optout" → opt-out registrado; outro ButtonPayload → ignorado (200, sem opt-out)', async () => {
      const w1 = await seedPrestador(pool, 't443-btn1', { phone: '+5491100090005' });
      const w2 = await seedPrestador(pool, 't443-btn2', { phone: '+5491100090006' });
      const r1 = await api.post(url, form({ From: 'whatsapp:+5491100090005', ButtonPayload: 'optout' }), FORM);
      const r2 = await api.post(url, form({ From: 'whatsapp:+5491100090006', ButtonPayload: 'otro_boton' }), FORM);
      expect(r1.status).toBe(200);
      expect(r2.status).toBe(200);
      expect((await optOut(w1.id)).length).toBe(1);
      expect(await optOut(w2.id)).toEqual([]);
    });

    it('mensagem de prestador no canal twilio → 200 vazio; handover/Chatwoot desligados na stack: nenhum efeito e 0 chamada ao Periskope', async () => {
      const w = await seedPrestador(pool, 't443-ho', { canal: 'twilio', phone: '+5491100090007' });
      const outAntes = Number((await pool.query(`SELECT count(*) FROM messaging_outbox`)).rows[0].count);
      const res = await api.post(url, form({ From: 'whatsapp:+5491100090007', Body: 'tengo una duda', MessageSid: 'SMt443ho' }), FORM);
      expect(res.status).toBe(200);
      expect(res.data).toBe('');
      expect(await optOut(w.id)).toEqual([]);
      expect(Number((await pool.query(`SELECT count(*) FROM messaging_outbox`)).rows[0].count)).toBe(outAntes);
    });
  });

  // ───────────────────────── Chatwoot mirror (445) ─────────────────────────
  describe('T280 #445 — POST /api/webhooks/chatwoot/mirror', () => {
    const url = '/api/webhooks/chatwoot/mirror';

    it('evento message_created válido → 200 vazio; espelho desligado: nenhuma nota (0 chamada ao Periskope)', async () => {
      const res = await api.post(url, {
        event: 'message_created', message_type: 'outgoing', private: false, content: 'texto sintético',
        conversation: { meta: { sender: { phone_number: '+5491100090008' } } },
      });
      expect(res.status).toBe(200);
      expect(res.data).toBe('');
    });

    it('corpo vazio e evento de outro tipo → o mesmo 200 vazio (LISTA: aceita qualquer corpo)', async () => {
      const r1 = await api.post(url, {});
      const r2 = await api.post(url, { event: 'conversation_status_changed' });
      expect(r1.status).toBe(200);
      expect(r1.data).toBe('');
      expect(r2.status).toBe(200);
      expect(r2.data).toBe('');
    });

    it('JSON malformado → 400 (o parser do Express recusa antes do controller)', async () => {
      const res = await api.post(url, '{nao-e-json', { headers: { 'Content-Type': 'application/json' } });
      expect(res.status).toBe(400);
    });
  });

  // ───────────────────────── Periskope inbound (441 e 446 = mesmo handler) ─────────────────────────
  const assinar = (raw: string) => createHmac('sha256', SEGREDO).update(raw).digest('hex');
  const enviar = (url: string, corpo: object, assinatura?: string | null) => {
    const raw = JSON.stringify(corpo);
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (assinatura !== null) headers['x-periskope-signature'] = assinatura ?? assinar(raw);
    return api.post(url, raw, { headers });
  };

  const casosPeriskope = (prefixo: string, tag: string) => {
    const url = `${prefixo}/periskope/inbound`;
    const novo = (n: number) => `+549110${tag.slice(1)}${n}`; // telefone sintético por caso

    it('sem x-periskope-signature → 403 { error: "Invalid signature" }', async () => {
      const res = await enviar(url, { event: 'message.created', data: {} }, null);
      expect(res.status).toBe(403);
      expect(res.data).toEqual({ error: 'Invalid signature' });
    });

    it('assinatura errada → 403 { error: "Invalid signature" }', async () => {
      const res = await enviar(url, { event: 'message.created', data: {} }, 'ff'.repeat(32));
      expect(res.status).toBe(403);
      expect(res.data).toEqual({ error: 'Invalid signature' });
    });

    it('assinatura válida + envelope inválido (sem "event") → 200 vazio, nada gravado', async () => {
      const res = await enviar(url, { data: {} });
      expect(res.status).toBe(200);
      expect(res.data).toBe('');
    });

    it('evento de outro tipo → 200 vazio (ignorado)', async () => {
      const res = await enviar(url, { event: 'chat.updated', data: {} });
      expect(res.status).toBe(200);
      expect(res.data).toBe('');
    });

    it('message.ack.updated: ack 3→delivered e ack 4→read atualizam outbox E log com o SID; ack fora do mapa (9) é ignorado (LISTA)', async () => {
      const w = await seedPrestador(pool, `${tag}-ack`);
      const sid = `stub-${tag}-ack`;
      const outId = await seedOutbox(pool, { workerId: w.id, slug: SLUG, status: 'sent', twilioSid: sid });
      const logId = await seedLogDisparo(pool, { workerId: w.id, slug: SLUG, twilioSid: sid });

      const r3 = await enviar(url, { event: 'message.ack.updated', data: { message_id: sid, ack: 3 } });
      expect(r3.status).toBe(200);
      expect(r3.data).toBe('');
      expect(await statusOutbox(outId)).toBe('delivered');
      expect((await statusLog(logId)).delivery_status).toBe('delivered');

      await enviar(url, { event: 'message.ack.updated', data: { message_id: sid, ack: 9 } });
      expect(await statusOutbox(outId)).toBe('delivered');

      await enviar(url, { event: 'message.ack.updated', data: { message_id: sid, ack: 4 } });
      expect(await statusOutbox(outId)).toBe('read');
      expect((await statusLog(logId)).delivery_status).toBe('read');
    });

    it('message.ack.updated com ack -1 → failed', async () => {
      const w = await seedPrestador(pool, `${tag}-nack`);
      const sid = `stub-${tag}-nack`;
      const outId = await seedOutbox(pool, { workerId: w.id, slug: SLUG, status: 'sent', twilioSid: sid });
      await enviar(url, { event: 'message.ack.updated', data: { message_id: sid, ack: -1 } });
      expect(await statusOutbox(outId)).toBe('failed');
    });

    it('message.created de prestador com palavra de opt-out → registra opt-out (user_request / whatsapp_inbound)', async () => {
      const phone = novo(1);
      const w = await seedPrestador(pool, `${tag}-optout`, { phone });
      const res = await enviar(url, { event: 'message.created', data: { chat_id: `${phone.replace('+', '')}@c.us`, body: ' Stop ', from_me: false } });
      expect(res.status).toBe(200);
      expect(res.data).toBe('');
      expect(await optOut(w.id)).toEqual([{ reason: 'user_request', source: 'whatsapp_inbound', opted_in_at: null }]);
    });

    it('message.created enviada por nós (from_me), de grupo (@g.us) ou texto comum → 200 e nenhum opt-out', async () => {
      const phone = novo(2);
      const w = await seedPrestador(pool, `${tag}-ign`, { phone });
      const chat = `${phone.replace('+', '')}@c.us`;
      for (const data of [
        { chat_id: chat, body: 'stop', from_me: true },
        { chat_id: '120363000000000001@g.us', body: 'stop', from_me: false },
        { chat_id: chat, body: 'hola, gracias', from_me: false },
      ]) {
        const res = await enviar(url, { event: 'message.created', data });
        expect(res.status).toBe(200);
        expect(res.data).toBe('');
      }
      expect(await optOut(w.id)).toEqual([]);
    });
  };

  describe('T280 #446 — POST /api/webhooks/periskope/inbound', () => casosPeriskope('/api/webhooks', 'p446'));
  describe('T280 #441 — POST /api/webhooks-test/periskope/inbound', () => casosPeriskope('/api/webhooks-test', 'p441'));
});
