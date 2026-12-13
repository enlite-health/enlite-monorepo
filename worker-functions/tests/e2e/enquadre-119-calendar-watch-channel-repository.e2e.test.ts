/**
 * Spec 119 (T153) — CalendarWatchChannelRepository contra o Postgres real. Sem Google, sem canal real; dados sintéticos
 * (calendar_id/channel_id com prefixo do run), apagados no afterAll pelo admin. Mata (sabotagem → vermelho): remover o
 * índice parcial `calendar_watch_channels_one_live` (teste de dois vivos) · a troca não herdar o sync_token.
 */
import { Pool, PoolClient } from 'pg';
import { CalendarWatchChannelRepository } from '../../src/modules/matching/infrastructure/CalendarWatchChannelRepository';

const DATABASE_URL =
  process.env.TEST_DATABASE_URL ||
  process.env.DATABASE_URL ||
  'postgresql://enlite_admin:enlite_password@localhost:5432/enlite_e2e';
const RUN = `t153-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const cal = (n: string) => `${RUN}-cal-${n}`;
const novo = (calendarId: string, n: string) => ({
  calendarId, channelId: `${RUN}-ch-${n}`, resourceId: `${RUN}-res-${n}`, tokenSha256: 'a'.repeat(64),
  expiresAt: new Date(Date.now() + 7 * 86400_000),
});

describe('spec 119 T153 — CalendarWatchChannelRepository', () => {
  let pool: Pool;
  let client: PoolClient;
  const repo = new CalendarWatchChannelRepository();

  beforeAll(async () => { pool = new Pool({ connectionString: DATABASE_URL }); });
  beforeEach(async () => { client = await pool.connect(); await client.query('BEGIN'); });
  afterEach(async () => { await client.query('ROLLBACK'); client.release(); });
  afterAll(async () => {
    await pool.query(`DELETE FROM calendar_watch_channels WHERE calendar_id LIKE $1`, [`${RUN}%`]);
    await pool.end();
  });

  it('primeiro canal: sem vivo antes, vivo depois, sync_token NULL (leitura completa)', async () => {
    expect(await repo.findLive(client, cal('a'))).toBeNull();
    const { stopped, created } = await repo.replace(client, novo(cal('a'), '1'));
    expect(stopped).toBeNull();
    expect(created.sync_token).toBeNull();
    expect((await repo.findLive(client, cal('a')))?.channel_id).toBe(`${RUN}-ch-1`);
  });

  it('renovação: troca atômica, antigo encerrado, novo vivo herda o sync_token, só 1 vivo', async () => {
    await repo.replace(client, novo(cal('b'), '1'));
    expect(await repo.setSyncToken(client, `${RUN}-ch-1`, 'tok-1')).toBe(true);
    const { stopped, created } = await repo.replace(client, novo(cal('b'), '2'));
    expect(stopped?.channel_id).toBe(`${RUN}-ch-1`);
    expect(created.sync_token).toBe('tok-1');
    const { rows } = await client.query(
      `SELECT channel_id, stopped_at FROM calendar_watch_channels WHERE calendar_id = $1 ORDER BY created_at, channel_id`, [cal('b')]);
    expect(rows.filter((r) => r.stopped_at === null).map((r) => r.channel_id)).toEqual([`${RUN}-ch-2`]);
    expect(rows).toHaveLength(2);
  });

  it('um vivo por agenda: dois INSERT vivos na mesma agenda → unique violation do índice parcial', async () => {
    const ins = (ch: string) => client.query(
      `INSERT INTO calendar_watch_channels (calendar_id, channel_id, resource_id, token_sha256, expires_at)
       VALUES ($1,$2,'r',$3, now() + interval '1 day')`, [cal('c'), `${RUN}-ch-${ch}`, 'b'.repeat(64)]);
    await ins('1');
    await expect(ins('2')).rejects.toMatchObject({ code: '23505', constraint: 'calendar_watch_channels_one_live' });
  });

  it('agendas diferentes têm um vivo cada', async () => {
    await repo.replace(client, novo(cal('d1'), '1'));
    await repo.replace(client, novo(cal('d2'), '2'));
    expect(await repo.findLive(client, cal('d1'))).not.toBeNull();
    expect(await repo.findLive(client, cal('d2'))).not.toBeNull();
  });

  it('stop: encerra o vivo, é idempotente; setSyncToken(null) zera; setSyncToken em encerrado não mexe', async () => {
    await repo.replace(client, novo(cal('e'), '1'));
    expect(await repo.setSyncToken(client, `${RUN}-ch-1`, 'x')).toBe(true);
    expect(await repo.setSyncToken(client, `${RUN}-ch-1`, null)).toBe(true);
    expect((await repo.findLive(client, cal('e')))?.sync_token).toBeNull();
    expect(await repo.stop(client, `${RUN}-ch-1`)).toBe(true);
    expect(await repo.stop(client, `${RUN}-ch-1`)).toBe(false);
    expect(await repo.setSyncToken(client, `${RUN}-ch-1`, 'y')).toBe(false);
    expect(await repo.findLive(client, cal('e'))).toBeNull();
  });
});
