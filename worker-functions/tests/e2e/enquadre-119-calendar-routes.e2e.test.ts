/**
 * Spec 119 (gate PR #1038, D354/D607) — rotas de backend do Calendar pela borda HTTP real, Postgres real. O Google NUNCA é
 * chamado: a API viva não tem ponto de injeção do gateway, então o ramo "token certo + estado exists" (que leria o Google) fica
 * FORA daqui; ele é provado pela classe, com Google falso, em `enquadre-119-import-calendar-rsvps.e2e.test.ts`.
 * Aqui: webhook com token errado / canal desconhecido / sem cabeçalhos / handshake `sync` → 200 SEM efeito (cursor e canal
 * intactos); renew sem segredo → 403 · com segredo e sem ENQUADRE_CALENDAR_WEBHOOK_URL → 503 (nada criado).
 * Limite: "sem efeito" no banco não distingue "rejeitou" de "tentou ler o Google e falhou" (sem credencial a leitura falha e o
 * webhook ainda responde 200); o que morre de verdade é o status das rotas (403/503) e a criação de canal. Massa sintética,
 * apagada no afterAll.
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

  async function semEfeito(headers: Record<string, string>): Promise<void> {
    const before = await channelRow();
    const res = await api.post(WEBHOOK, {}, { headers });
    expect(res.status).toBe(200);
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
