import type { Pool } from 'pg';
import { INCOMPLETE_REMINDER_SLUGS } from './reminderRecipientGuards';

/**
 * Trava diária de lembrete de incompleto (DF-8): 1 por prestador por dia somando os dois slugs. Usada pelo T9 e pelo lembrete do serviço.
 * A guarda SQL checa os dois slugs, mas a PK da trava é por slug: "checar e inserir" sem serialização deixa os dois processos
 * enviarem no mesmo dia. Aqui o check e o INSERT vão na MESMA transação, sob pg_advisory_xact_lock por prestador e dia
 * (o 2º SELECT já enxerga o commit do 1º: READ COMMITTED tira o snapshot por statement, depois de a trava ser tomada).
 * Devolve true = trava tomada (pode enviar); false = outro slug ou este mesmo já tomou hoje.
 */
export async function acquireDailyReminderLock(db: Pool, workerId: string, slug: string, batchId: string): Promise<boolean> {
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    await client.query(`SELECT pg_advisory_xact_lock(hashtext('reminder:' || $1::text || ':' || CURRENT_DATE::text))`, [workerId]);
    const taken = await client.query(
      `SELECT 1 FROM worker_reminder_state WHERE worker_id = $1 AND template_slug = ANY($2::text[]) AND sent_date = CURRENT_DATE LIMIT 1`,
      [workerId, [...INCOMPLETE_REMINDER_SLUGS]],
    );
    if (taken.rows.length > 0) {
      await client.query('ROLLBACK');
      return false;
    }
    const ins = await client.query(
      `INSERT INTO worker_reminder_state (worker_id, template_slug, sent_date, status, batch_id)
       VALUES ($1, $2, CURRENT_DATE, 'pending', $3)
       ON CONFLICT (worker_id, template_slug, sent_date) DO NOTHING
       RETURNING worker_id`,
      [workerId, slug, batchId],
    );
    await client.query('COMMIT');
    return ins.rows.length > 0;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined); // a causa é o erro original; o ROLLBACK é só limpeza
    throw err;
  } finally {
    client.release();
  }
}
