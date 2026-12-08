/**
 * talentum-card-outcome-check.e2e.test.ts @integration
 *
 * Trava um acoplamento sem aviso: a lista `TALENTUM_CARD_OUTCOMES` (TypeScript) e o
 * `CHECK (card_outcome IN (…))` de `talentum_webhook_inbox` (migration 606) são a MESMA lista escrita em dois lugares.
 * Valor novo no código sem a migration passaria em todo teste unitário (mock) e quebraria na gravação de PROCESSED,
 * dentro da transação do processador — a linha da inbox viraria FAILED.
 *
 * Não testa comportamento do processador: testa que as duas listas continuam sendo uma só.
 */
import { Pool } from 'pg';
import { TALENTUM_CARD_OUTCOMES } from '../../src/modules/matching/domain/TalentumCardOutcome';

const DATABASE_URL = process.env.DATABASE_URL || 'postgresql://enlite_admin:enlite_password@localhost:5432/enlite_e2e';
const HASH_PREFIX = 'card-outcome-check-';

describe('card_outcome: a lista do código e o CHECK do banco são a mesma @integration', () => {
  let pool: Pool;

  const insertRow = (outcome: string | null, hash: string) =>
    pool.query(
      `INSERT INTO talentum_webhook_inbox (body_hash, action, environment, state, card_outcome)
       VALUES ($1, 'PRESCREENING_RESPONSE', 'production', 'PROCESSED', $2)`,
      [`${HASH_PREFIX}${hash}`, outcome],
    );

  beforeAll(() => { pool = new Pool({ connectionString: DATABASE_URL }); });

  afterAll(async () => {
    await pool.query(`DELETE FROM talentum_webhook_inbox WHERE body_hash LIKE $1`, [`${HASH_PREFIX}%`]);
    await pool.end();
  });

  it('o banco aceita TODOS os valores que o código sabe gravar', async () => {
    for (const outcome of TALENTUM_CARD_OUTCOMES) {
      await expect(insertRow(outcome, outcome)).resolves.toBeDefined();
    }
    const { rows } = await pool.query<{ n: string }>(
      `SELECT count(DISTINCT card_outcome) AS n FROM talentum_webhook_inbox WHERE body_hash LIKE $1`, [`${HASH_PREFIX}%`],
    );
    expect(Number(rows[0].n)).toBe(TALENTUM_CARD_OUTCOMES.length);
  });

  it('aceita NULL (linhas anteriores à 606) e recusa valor que o código NÃO conhece', async () => {
    await expect(insertRow(null, 'null')).resolves.toBeDefined();
    await expect(insertRow('OUTCOME_INVENTED', 'invented')).rejects.toThrow();
  });
});
