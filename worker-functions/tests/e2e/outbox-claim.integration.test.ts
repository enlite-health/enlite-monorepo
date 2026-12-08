/**
 * outbox-claim.integration.test.ts — spec 103 (claim da outbox)
 *
 * Banco REAL (Postgres do stack), processador REAL, provedor DUBLÊ (`IMessagingService` falso que conta chamadas).
 * Envios reais = 0: nada aqui fala com Twilio/Periskope. O prestador é semeado com `is_test=false`
 * de propósito — `is_test=true` gravaria `suppressed` ANTES do envio e passaria sem a reserva (QA-13).
 */
import { Pool } from 'pg';
import { OutboxProcessor } from '../../src/modules/notification/infrastructure/OutboxProcessor';
import { IMessagingService, MessageSentResult, SendWhatsAppOptions } from '../../src/modules/notification/domain/IMessagingService';
import { PROVIDER_NO_RESPONSE_ERROR } from '../../src/modules/notification/domain/outboxOutcome';
import { Result } from '../../src/shared/utils/Result';
import { logger } from '../../src/shared/logging';

const DATABASE_URL =
  process.env.DATABASE_URL || 'postgresql://enlite_admin:enlite_password@localhost:5432/enlite_e2e';
const SLUG_PREFIX = 'e2e-103-';

class FakeMessaging implements IMessagingService {
  calls: { slug: string; at: number }[] = [];
  outcome: 'ok' | 'no-response' = 'ok';
  constructor(private readonly clock: () => number = () => Date.now(), private readonly holdMs = 150) {}
  async sendWhatsApp(o: SendWhatsAppOptions): Promise<Result<MessageSentResult>> {
    this.calls.push({ slug: o.templateSlug, at: this.clock() });
    // Segura o "provedor" um instante: é nessa janela que a 2ª entrega concorrente chegaria.
    await new Promise((r) => setTimeout(r, this.holdMs));
    if (this.outcome === 'no-response') return Result.fail<MessageSentResult>(PROVIDER_NO_RESPONSE_ERROR);
    return Result.ok<MessageSentResult>({ externalId: `fake-${this.calls.length}`, status: 'queued', to: o.to });
  }
  async sendWithContentSid(): Promise<Result<MessageSentResult>> {
    throw new Error('não usado');
  }
  callsFor(slug: string) {
    return this.calls.filter((c) => c.slug === slug);
  }
}

describe('spec 103 — claim da outbox (banco real, provedor dublê)', () => {
  let pool: Pool;
  let workerId = '';
  const instantSleep = async () => undefined;

  async function seed(slug: string, opts: { status?: string; ageMin?: number; processedAgoMin?: number } = {}): Promise<string> {
    const r = await pool.query<{ id: string }>(
      `INSERT INTO messaging_outbox (worker_id, template_slug, variables, status, created_at, processed_at)
       VALUES ($1, $2, '{}'::jsonb, $3, NOW() - ($4 * INTERVAL '1 minute'),
               CASE WHEN $5::int IS NULL THEN NULL ELSE NOW() - ($5 * INTERVAL '1 minute') END)
       RETURNING id`,
      [workerId, slug, opts.status ?? 'pending', opts.ageMin ?? 1, opts.processedAgoMin ?? null],
    );
    return r.rows[0].id;
  }
  const row = async (id: string) =>
    (await pool.query<{ status: string; attempts: number; error: string | null }>(
      `SELECT status, attempts, error FROM messaging_outbox WHERE id = $1`, [id])).rows[0];

  beforeAll(async () => {
    pool = new Pool({ connectionString: DATABASE_URL });
    const uniq = Date.now();
    const w = await pool.query<{ id: string }>(
      `INSERT INTO workers (auth_uid, email, phone, status, country, occupation, messaging_channel, is_test, created_at, updated_at)
       VALUES ($1, $2, $3, 'REGISTERED', 'AR', 'AT', 'twilio', false, NOW(), NOW()) RETURNING id`,
      [`e2e-103-${uniq}`, `e2e.103.${uniq}@test.local`, `+549117${String(uniq).slice(-7)}`],
    );
    workerId = w.rows[0].id;
  });

  afterEach(async () => {
    await pool.query(`DELETE FROM whatsapp_bulk_dispatch_logs WHERE worker_id = $1`, [workerId]);
    await pool.query(`DELETE FROM messaging_outbox WHERE template_slug LIKE $1`, [`${SLUG_PREFIX}%`]);
    jest.restoreAllMocks();
  });

  afterAll(async () => {
    await pool.query(`DELETE FROM workers WHERE id = $1`, [workerId]);
    await pool.end();
  });

  it('CA-1: duas entregas concorrentes da mesma linha → 1 chamada ao provedor e 1 outbox.claim.lost', async () => {
    const slug = `${SLUG_PREFIX}ca1`;
    const id = await seed(slug);
    const fake = new FakeMessaging();
    const infoSpy = jest.spyOn(logger, 'info');
    const p = new OutboxProcessor(fake, pool, instantSleep);

    await Promise.all([p.processById(id), p.processById(id)]);

    expect(fake.callsFor(slug)).toHaveLength(1);
    expect(infoSpy.mock.calls.filter((c) => c[1] === 'outbox.claim.lost')).toHaveLength(1);
    expect((await row(id)).status).toBe('sent');
  });

  it('CA-2: task + sweep na mesma linha → 1 chamada', async () => {
    const slug = `${SLUG_PREFIX}ca2`;
    const id = await seed(slug, { ageMin: 20 });
    const fake = new FakeMessaging();
    const p = new OutboxProcessor(fake, pool, instantSleep);

    await Promise.all([p.processById(id), p.processBatch()]);

    expect(fake.callsFor(slug)).toHaveLength(1);
    expect((await row(id)).status).toBe('sent');
  });

  it('CA-3: o sweep deixa a linha de 5 min em paz e espaça >= 2.000 ms entre os envios das de 20 min', async () => {
    const slug = `${SLUG_PREFIX}ca3`;
    const young = await seed(slug, { ageMin: 5 });
    const old = [await seed(slug, { ageMin: 20 }), await seed(slug, { ageMin: 21 }), await seed(slug, { ageMin: 22 })];
    let now = 0; // relógio falso: só avança quando o processador "dorme"
    const fake = new FakeMessaging(() => now, 0);
    const p = new OutboxProcessor(fake, pool, async (ms) => { now += ms; });

    await p.processBatch();

    expect((await row(young)).status).toBe('pending');
    expect(fake.callsFor(slug)).toHaveLength(3);
    const times = fake.callsFor(slug).map((c) => c.at);
    expect(times[1] - times[0]).toBeGreaterThanOrEqual(2000);
    expect(times[2] - times[1]).toBeGreaterThanOrEqual(2000);
    for (const id of old) expect((await row(id)).status).toBe('sent');
  });

  it('CA-5: KMS lança depois da reserva → volta a pending (attempts+1, só a classe do erro) e a exceção sobe', async () => {
    const slug = `${SLUG_PREFIX}ca5`;
    const id = await seed(slug);
    await pool.query(`UPDATE workers SET whatsapp_phone_encrypted = 'x' WHERE id = $1`, [workerId]);
    const fake = new FakeMessaging();
    const p = new OutboxProcessor(fake, pool, instantSleep);
    (p as unknown as { encryptionService: unknown }).encryptionService = {
      decrypt: async () => { throw new Error('kms indisponível +5491100000000'); },
    };

    try {
      await expect(p.processById(id)).rejects.toThrow('kms indisponível');
    } finally {
      await pool.query(`UPDATE workers SET whatsapp_phone_encrypted = NULL WHERE id = $1`, [workerId]);
    }

    expect(fake.callsFor(slug)).toHaveLength(0);
    expect(await row(id)).toEqual({ status: 'pending', attempts: 1, error: 'pre-send error: Error' });
  });

  it('CA-6: falha sem resposta do provedor → failed "unknown outcome", e a 2ª entrega não manda de novo', async () => {
    const slug = `${SLUG_PREFIX}ca6`;
    const id = await seed(slug);
    const fake = new FakeMessaging();
    fake.outcome = 'no-response';
    const p = new OutboxProcessor(fake, pool, instantSleep);

    await p.processById(id);
    await p.processById(id);

    expect(fake.callsFor(slug)).toHaveLength(1);
    expect(await row(id)).toMatchObject({ status: 'failed', error: 'unknown outcome: provider no response' });
  });

  it('CA-7: sending há 11 min vira failed "crash during send"; a de 9 min fica intacta', async () => {
    const slug = `${SLUG_PREFIX}ca7`;
    const old = await seed(slug, { status: 'sending', ageMin: 30, processedAgoMin: 11 });
    const fresh = await seed(slug, { status: 'sending', ageMin: 30, processedAgoMin: 9 });
    const p = new OutboxProcessor(new FakeMessaging(), pool, instantSleep);

    await p.processBatch();

    expect(await row(old)).toMatchObject({ status: 'failed', error: 'unknown outcome: crash during send' });
    expect((await row(fresh)).status).toBe('sending');
  });

  it('CA-11: exceção DEPOIS do provedor não devolve a pending — fica sending, a 2ª entrega não manda, o sweep fecha como crash', async () => {
    const slug = `${SLUG_PREFIX}ca11`;
    const id = await seed(slug);
    const fake = new FakeMessaging();
    // O banco do processador falha só no UPDATE de "sent" (o que vem DEPOIS do provedor).
    const flaky = {
      query: (sql: string, params?: unknown[]) => {
        if (typeof sql === 'string' && sql.includes("SET status = 'sent'")) return Promise.reject(new Error('db caiu'));
        return pool.query(sql, params as unknown[]);
      },
    } as unknown as Pool;
    const p = new OutboxProcessor(fake, flaky, instantSleep);

    await expect(p.processById(id)).rejects.toThrow('db caiu');
    expect((await row(id)).status).toBe('sending');

    await p.processById(id);
    expect(fake.callsFor(slug)).toHaveLength(1);

    await pool.query(`UPDATE messaging_outbox SET processed_at = NOW() - INTERVAL '11 minutes' WHERE id = $1`, [id]);
    await new OutboxProcessor(fake, pool, instantSleep).processBatch();
    expect(await row(id)).toMatchObject({ status: 'failed', error: 'unknown outcome: crash during send' });
    expect(fake.callsFor(slug)).toHaveLength(1);
  });
});
