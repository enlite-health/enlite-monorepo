/**
 * Spec 119 (gate PR #1038) — ImportCalendarRsvps com pool PEQUENO e Postgres real, Google falso (nunca chamado).
 * Defeito medido no gate: o lock de SESSÃO da agenda segurava uma conexão e o `withActorContext` interno pedia outra do mesmo
 * pool; com o pool cheio de leituras presas ao lock, ninguém avançava até o timeout. Agora o lock é `pg_advisory_xact_lock` na
 * mesma transação. Mata (sabotagem → vermelho): voltar ao `pg_advisory_lock` de sessão em conexão separada · tirar o lock (maxInFlight e cursores lidos).
 */
import { createHash } from 'crypto';
import { Pool } from 'pg';
import { ImportCalendarRsvps } from '../../src/modules/matching/application/ImportCalendarRsvps';

const DATABASE_URL =
  process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || 'postgresql://enlite_admin:enlite_password@localhost:5432/enlite_e2e';
const RUN = `t119pool-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const CAL = `${RUN}-cal`;

describe('spec 119 — ImportCalendarRsvps não trava o pool (lock de transação) @integration', () => {
  let admin: Pool;
  let small: Pool;

  beforeAll(async () => {
    admin = new Pool({ connectionString: DATABASE_URL });
    small = new Pool({ connectionString: DATABASE_URL, max: 2, connectionTimeoutMillis: 4000 });
    await admin.query(
      `INSERT INTO calendar_watch_channels (calendar_id, channel_id, resource_id, token_sha256, expires_at, sync_token)
       VALUES ($1,$2,$3,$4,$5,'tok-0')`,
      [CAL, `${RUN}-ch`, `${RUN}-res`, createHash('sha256').update(RUN).digest('hex'), new Date(Date.now() + 86_400_000)],
    );
  });
  afterAll(async () => {
    await admin.query(`DELETE FROM calendar_watch_channels WHERE calendar_id = $1`, [CAL]);
    await Promise.all([admin.end(), small.end()]);
  });

  it('6 leituras simultâneas da MESMA agenda num pool de 2 terminam (sem timeout) e o cursor avança', async () => {
    let calls = 0;
    let inFlight = 0;
    let maxInFlight = 0;
    const seen: Array<string | null | undefined> = [];
    const gateway = {
      listEvents: async (input: { syncToken?: string | null }) => {
        seen.push(input.syncToken);
        maxInFlight = Math.max(maxInFlight, ++inFlight);
        await new Promise((r) => setTimeout(r, 50));
        inFlight--;
        return { events: [], nextSyncToken: `tok-${++calls}` };
      },
    };
    const importer = new ImportCalendarRsvps(small, gateway);
    const out = await Promise.all(Array.from({ length: 6 }, () => importer.execute(CAL)));
    expect(out.every((r) => r.channel === true)).toBe(true);
    expect(calls).toBe(6);
    // Sem o lock da agenda, 2 leituras (pool de 2) entram juntas no Google e leem o MESMO cursor.
    expect(maxInFlight).toBe(1);
    expect(seen).toEqual(['tok-0', 'tok-1', 'tok-2', 'tok-3', 'tok-4', 'tok-5']);
    const { rows } = await admin.query(`SELECT sync_token FROM calendar_watch_channels WHERE calendar_id = $1`, [CAL]);
    expect(rows[0].sync_token).toBe('tok-6');
  });
});
