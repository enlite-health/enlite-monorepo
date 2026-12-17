import type { Pool, PoolClient } from 'pg';
import { VACANCY_CLOSED_EVENT, type VacancyClosedPayload } from '@modules/regua/domain/types';
import { enqueueDomainEvent } from './enqueueDomainEvent';

const CLOSING: ReadonlyArray<string> = ['CLOSED', 'DE_BAJA'];

/**
 * Spec 123 (DF-8 / T045): emite `vacancy.closed` quando a vaga PASSOU a CLOSED/DE_BAJA. Chamada pelos 4 escritores de
 * status (baixa manual, serviço desativado, soft-delete, ClickUp), na transação do próprio UPDATE quando há uma. Sem
 * mudança (antes === depois) não emite: o evento é "fechou", não "está fechada". Reentrega é inofensiva no consumidor.
 */
export async function enqueueVacancyClosedIfChanged(
  db: Pool | PoolClient,
  p: { vacancyId: string; before: string | null | undefined; after: string | null | undefined },
): Promise<boolean> {
  if (!p.after || !CLOSING.includes(p.after) || p.before === p.after) return false;
  const payload: VacancyClosedPayload = { vacancyId: p.vacancyId, status: p.after as VacancyClosedPayload['status'], closedAt: new Date().toISOString() };
  await enqueueDomainEvent(db, { event: VACANCY_CLOSED_EVENT, payload });
  return true;
}

/**
 * Escritor sem transação própria (repositório sobre o pool): o UPDATE e o `vacancy.closed` saem na MESMA transação, senão uma
 * falha entre os dois perderia o evento para sempre (a reentrega já veria o status igual). `sql` é um UPDATE em job_postings
 * que devolve `status` (depois) e `status_before` (antes, via CTE `prev`); só emite se mudou para CLOSED/DE_BAJA.
 */
export async function updateStatusEmittingClosed(pool: Pool, vacancyId: string, sql: string, params: unknown[]): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query<{ status: string | null; status_before: string | null }>(sql, params);
    if (rows[0]) await enqueueVacancyClosedIfChanged(client, { vacancyId, before: rows[0].status_before, after: rows[0].status });
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}
