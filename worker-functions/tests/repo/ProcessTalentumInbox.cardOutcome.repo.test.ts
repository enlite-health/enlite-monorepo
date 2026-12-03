/**
 * ProcessTalentumInbox.cardOutcome.repo.test.ts — Postgres REAL, caso de uso in-process (sem API, sem HTTP).
 *
 * Spec 111 T010: a linha da inbox guarda em `card_outcome` o que o webhook fez no card.
 *  1. linha ANALYZED processada: card_outcome = o que o processador devolveu (≠ NULL)
 *  2. linha de criação de vaga (action PRESCREENING): card_outcome = JOB_POSTING_EVENT
 *  3. redrive de linha UNSUPPORTED: ao passar vira PROCESSED e grava o resultado
 *
 * O processador de prescreening é dublê (devolve um outcome fixo): o que se prova aqui é o caminho
 * use case → port → UPDATE no banco real. O cálculo do outcome é do teste do ProcessTalentumPrescreening.
 */
import { Pool } from 'pg';
import { ProcessTalentumInboxUseCase } from '../../src/modules/integration/application/ProcessTalentumInboxUseCase';
import { TalentumInboxRepository } from '../../src/modules/integration/infrastructure/TalentumInboxRepository';
import type { TalentumCardOutcome } from '../../src/modules/matching/domain/TalentumCardOutcome';

const DATABASE_URL = process.env.DATABASE_URL || 'postgresql://enlite_admin:enlite_password@localhost:5432/enlite_e2e';
const TAG = `cardoutcome${Date.now()}`;

// KMS de teste: o corpo só precisa fazer a ida e volta (nada de PII real aqui).
const fakeKms = {
  encrypt: async (plain: string) => Buffer.from(plain).toString('base64'),
  decrypt: async (enc: string | null | undefined) => Buffer.from(enc ?? '', 'base64').toString('utf8'),
};

const responsePayload = (n: number) => ({
  action: 'PRESCREENING_RESPONSE',
  subtype: 'ANALYZED',
  data: {
    prescreening: { id: `${TAG}-ps-${n}`, name: 'CASO SINTETICO' },
    profile: { id: `${TAG}-pf-${n}`, firstName: 'A', lastName: 'B', email: `${TAG}.${n}@example.test`, phoneNumber: '+5491100001111', registerQuestions: [] },
    response: { id: `${TAG}-r-${n}`, state: [], score: 80, statusLabel: 'QUALIFIED' },
  },
});

describe('ProcessTalentumInbox grava card_outcome (banco real)', () => {
  let pool: Pool;
  let repo: TalentumInboxRepository;
  const hashes: string[] = [];

  async function seed(n: number, over: { action: string; subtype: string | null; state?: string; payload: unknown; psc?: string; pf?: string }) {
    const hash = `${TAG}-${n}`;
    hashes.push(hash);
    const { rows } = await pool.query(
      `INSERT INTO talentum_webhook_inbox
         (body_hash, action, subtype, talentum_prescreening_id, talentum_profile_id, environment, state, payload_enc)
       VALUES ($1, $2, $3, $4, $5, 'test', $6, $7) RETURNING id`,
      [hash, over.action, over.subtype, over.psc ?? null, over.pf ?? null, over.state ?? 'RECEIVED', await fakeKms.encrypt(JSON.stringify(over.payload))],
    );
    return rows[0].id as string;
  }

  const outcomeOf = async (id: string) =>
    (await pool.query(`SELECT state, card_outcome FROM talentum_webhook_inbox WHERE id = $1`, [id])).rows[0] as { state: string; card_outcome: string | null };

  const build = (cardOutcome: TalentumCardOutcome | null = 'CARD_KEPT_HIGHER_STAGE') => {
    const processor = { execute: jest.fn(async () => ({ cardOutcome })) };
    const creator = { execute: jest.fn(async () => undefined) };
    return { processor, creator, uc: new ProcessTalentumInboxUseCase(pool, repo, processor, creator) };
  };

  beforeAll(() => {
    pool = new Pool({ connectionString: DATABASE_URL });
    repo = new TalentumInboxRepository(fakeKms);
  });

  afterAll(async () => {
    await pool.query(`DELETE FROM talentum_webhook_inbox WHERE body_hash LIKE $1`, [`${TAG}-%`]);
    await pool.end();
  });

  it('linha ANALYZED processada: card_outcome é o que o processador devolveu', async () => {
    const id = await seed(1, { action: 'PRESCREENING_RESPONSE', subtype: 'ANALYZED', payload: responsePayload(1), psc: `${TAG}-ps-1`, pf: `${TAG}-pf-1` });
    const { uc, processor } = build('CARD_KEPT_HIGHER_STAGE');

    const r = await uc.execute(id);

    expect(r).toMatchObject({ outcome: 'PROCESSED', processed: 1 });
    expect(processor.execute).toHaveBeenCalledTimes(1);
    expect(await outcomeOf(id)).toEqual({ state: 'PROCESSED', card_outcome: 'CARD_KEPT_HIGHER_STAGE' });
  });

  it('linha de criação de vaga (PRESCREENING.CREATED): card_outcome = JOB_POSTING_EVENT', async () => {
    const id = await seed(2, {
      action: 'PRESCREENING', subtype: 'CREATED', payload: { action: 'PRESCREENING', subtype: 'CREATED', data: { _id: `${TAG}-proj`, name: 'CASO SINTETICO' } },
    });
    const { uc, creator, processor } = build();

    await uc.execute(id);

    expect(creator.execute).toHaveBeenCalledTimes(1);
    expect(processor.execute).not.toHaveBeenCalled();
    expect(await outcomeOf(id)).toEqual({ state: 'PROCESSED', card_outcome: 'JOB_POSTING_EVENT' });
  });

  it('redrive de linha UNSUPPORTED: o push não mexe; o redrive processa e grava o resultado', async () => {
    const id = await seed(3, {
      action: 'PRESCREENING_RESPONSE', subtype: 'ANALYZED', state: 'UNSUPPORTED', payload: responsePayload(3), psc: `${TAG}-ps-3`, pf: `${TAG}-pf-3`,
    });
    const { uc, processor } = build('CARD_MOVED');

    expect((await uc.execute(id)).outcome).toBe('SKIPPED');
    expect(await outcomeOf(id)).toEqual({ state: 'UNSUPPORTED', card_outcome: null });

    expect((await uc.execute(id, { reprocess: true })).outcome).toBe('PROCESSED');
    expect(processor.execute).toHaveBeenCalledTimes(1);
    expect(await outcomeOf(id)).toEqual({ state: 'PROCESSED', card_outcome: 'CARD_MOVED' });
  });
});
