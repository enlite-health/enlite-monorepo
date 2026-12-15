import type { PoolClient } from 'pg';

/**
 * Trava (advisory, escopo da transação) que serializa carga, edição e Sync das
 * perguntas de uma vaga. Único lugar com o literal da chave: um segundo lugar
 * com outra chave deixaria de serializar sem ninguém perceber (spec 120, DF-7).
 */
export async function lockQuestionnaireWrite(
  client: Pick<PoolClient, 'query'>,
  jobPostingId: string,
): Promise<void> {
  await client.query("SELECT pg_advisory_xact_lock(hashtext('pq-load:' || $1))", [
    jobPostingId,
  ]);
}
