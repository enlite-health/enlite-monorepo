import type { PoolClient } from 'pg';

/**
 * Apaga os `domain_events` (sem FK) cujo payload aponta para worker/vaga de TESTE já confirmados pelo chamador
 * (is_test, sem alocação). Mora aqui porque `domain_events` é do módulo notification (architecture/ownership.json):
 * a faxina por id chama esta função em vez de escrever na tabela de outro dono. Roda no client da transação dela.
 */
export async function deleteTestEntityDomainEvents(
  client: PoolClient,
  workerIds: readonly string[],
  jobPostingIds: readonly string[],
): Promise<number> {
  if (!workerIds.length && !jobPostingIds.length) return 0;
  const res = await client.query(
    `DELETE FROM domain_events
     WHERE payload->>'workerId' = ANY($1::text[]) OR payload->>'jobPostingId' = ANY($2::text[])`,
    [workerIds, jobPostingIds],
  );
  return res.rowCount ?? 0;
}
