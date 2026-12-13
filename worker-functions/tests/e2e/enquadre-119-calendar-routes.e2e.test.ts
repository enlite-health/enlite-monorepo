/**
 * Spec 119 (gate PR #1038, D354/D607) — rotas de backend do Calendar pela borda HTTP real, Postgres real. O Google NUNCA é
 * chamado: a API viva não tem ponto de injeção do gateway, então o ramo "token certo + estado exists" (que leria o Google) fica
 * FORA daqui; ele é provado pela classe, com Google falso, em `enquadre-119-import-calendar-rsvps.e2e.test.ts`.
 * Aqui: webhook com token errado / canal desconhecido / sem cabeçalhos / handshake `sync` → 200 SEM efeito (cursor e canal
 * intactos); renew sem segredo → 403 · com segredo e sem ENQUADRE_CALENDAR_WEBHOOK_URL → 503 (nada criado).
 * "Sem efeito" no banco NÃO distingue "rejeitou" de "aceitou e a leitura do Google falhou" (sem credencial ela falha, a transação
 * dá rollback e o webhook ainda responde 200). Quem distingue é o advisory lock da agenda: o teste segura o lock numa transação
 * própria e dispara o webhook; se o controller aceitou, o import fica ESPERANDO o lock (visível em `pg_locks`, granted=false) —
 * se recusou, responde na hora sem tocar o lock. O caso `token certo + exists` é o controle positivo (o instrumento enxerga
 * aceitação). Massa sintética, apagada no afterAll.
 */
import { createHash } from 'crypto';
import { Pool } from 'pg';
import { AxiosInstance } from 'axios';
import { createApiClient, waitForBackend } from './helpers';

const DATABASE_URL =
  process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || 'postgresql://enlite_admin:enlite_password@localhost:5432/enlite_e2e';
const INTERNAL_SECRET = process.env.INTERNAL_TOKEN_SECRET || 'test-secret-for-e2e-only';
const RUN = `t119gate-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const CAL = `${RUN}-cal`;
const CHANNEL = `${RUN}-ch`;
const TOKEN = `${RUN}-token`;
const SEED_SYNC = 'sync-token-semeado';
const WEBHOOK = '/api/webhooks/google-calendar';
const RENEW = '/api/internal/enquadre/calendar-watch/renew';

describe('spec 119 — rotas do Calendar pela borda (webhook + renew) @integration', () => {
  const api: AxiosInstance = createApiClient();
  let pool: Pool;

  const hdr = (channel: string, token: string, state = 'exists') => ({
    'x-goog-channel-id': channel, 'x-goog-channel-token': token, 'x-goog-resource-state': state,
  });
  const channelRow = async () =>
    (await pool.query(`SELECT sync_token, stopped_at, expires_at FROM calendar_watch_channels WHERE calendar_id = $1`, [CAL])).rows;
  const totalChannels = async () => Number((await pool.query(`SELECT count(*) FROM calendar_watch_channels`)).rows[0].count);

  beforeAll(async () => {
    pool = new Pool({ connectionString: DATABASE_URL });
    await waitForBackend(api);
    await pool.query(`DELETE FROM calendar_watch_channels WHERE calendar_id = $1`, [CAL]);
    await pool.query(
      `INSERT INTO calendar_watch_channels (calendar_id, channel_id, resource_id, token_sha256, expires_at, sync_token)
       VALUES ($1,$2,$3,$4,$5,$6)`,
      [CAL, CHANNEL, `${RUN}-res`, createHash('sha256').update(TOKEN).digest('hex'), new Date(Date.now() + 7 * 86_400_000), SEED_SYNC],
    );
  });
  afterAll(async () => {
    await pool.query(`DELETE FROM calendar_watch_channels WHERE calendar_id = $1`, [CAL]);
    await pool.end();
  });

  /** Dispara o webhook com o lock da agenda preso por nós; devolve se o import chegou a esperar por ele (= o controller aceitou). */
  async function dispararEVerSeAceitou(headers: Record<string, string>): Promise<{ aceito: boolean; status: number }> {
    const key = `enquadre-rsvp:${CAL}`;
    const holder = await pool.connect();
    try {
      await holder.query('BEGIN');
      await holder.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [key]);
      let settled = false;
      const request = api.post(WEBHOOK, {}, { headers }).finally(() => { settled = true; });
      let aceito = false;
      for (let i = 0; i < 60 && !aceito && !settled; i++) {
        const { rows } = await pool.query(
          `SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND NOT granted AND ((classid::bigint << 32) | objid::bigint) = hashtextextended($1, 0)`,
          [key],
        );
        aceito = rows.length > 0;
        if (!aceito) await new Promise((r) => setTimeout(r, 50));
      }
      await holder.query('COMMIT'); // solta o lock: o import (se aceito) segue, falha sem credencial e o webhook responde 200
      return { aceito, status: (await request).status };
    } finally {
      await holder.query('ROLLBACK').catch(() => undefined);
      holder.release();
    }
  }

  async function semEfeito(headers: Record<string, string>): Promise<void> {
    const before = await channelRow();
    const { aceito, status } = await dispararEVerSeAceitou(headers);
    expect(aceito).toBe(false);
    expect(status).toBe(200);
    expect(await channelRow()).toEqual(before);
    expect(before).toHaveLength(1);
    expect(before[0].sync_token).toBe(SEED_SYNC);
    expect(before[0].stopped_at).toBeNull();
  }

  describe('POST /api/webhooks/google-calendar', () => {
    it('token errado: 200 e o canal fica intacto', () => semEfeito(hdr(CHANNEL, 'token-errado')));
    it('channel id desconhecido (com token certo de outro canal): 200 e nada muda', () => semEfeito(hdr(`${RUN}-nao-existe`, TOKEN)));
    it('sem cabeçalhos do Google: 200 e nada muda', () => semEfeito({}));
    it('token certo + handshake `sync`: 200, não lê o Google, cursor intacto', () => semEfeito(hdr(CHANNEL, TOKEN, 'sync')));
    it('controle positivo: token certo + `exists` ESPERA o lock da agenda (o instrumento enxerga aceitação)', async () => {
      const { aceito, status } = await dispararEVerSeAceitou(hdr(CHANNEL, TOKEN));
      expect(aceito).toBe(true);
      expect(status).toBe(200);
    });
  });

  describe('POST /api/internal/enquadre/calendar-watch/renew', () => {
    it('sem X-Internal-Secret: 403 e não cria canal', async () => {
      const before = await totalChannels();
      const res = await api.post(RENEW, {});
      expect(res.status).toBe(403);
      expect(await totalChannels()).toBe(before);
    });
    it('segredo errado: 403', async () => {
      expect((await api.post(RENEW, {}, { headers: { 'X-Internal-Secret': `${INTERNAL_SECRET}-x` } })).status).toBe(403);
    });
    it('com o segredo e sem ENQUADRE_CALENDAR_WEBHOOK_URL: 503 e nada criado', async () => {
      const before = await totalChannels();
      const res = await api.post(RENEW, {}, { headers: { 'X-Internal-Secret': INTERNAL_SECRET } });
      expect(res.status).toBe(503);
      expect(res.data).toMatchObject({ success: false });
      expect(await totalChannels()).toBe(before);
    });
  });
});
