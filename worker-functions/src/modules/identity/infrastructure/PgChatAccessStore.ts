import type { Pool } from 'pg';
import { DatabaseConnection } from '@shared/database/DatabaseConnection';
import { enqueueDomainEvent } from '@shared/events/enqueueDomainEvent';
import type { ChatAccessStore } from '../ports/ChatAccess';

/** `ChatAccessStore` over the `iam` read functions; the deferred request goes to the `domain_events` outbox. */
export class PgChatAccessStore implements ChatAccessStore {
  constructor(private db?: Pool) {}

  private get pool(): Pool {
    return (this.db ??= DatabaseConnection.getInstance().getPool());
  }

  async personRootOf(uid: string): Promise<string | null> {
    const { rows } = await this.pool.query<{ root: string | null }>(
      `SELECT iam.person_root(iam.resolve_person('firebase', $1)) AS root`,
      [uid],
    );
    return rows[0]?.root ?? null;
  }

  async hasOtherLiveLogin(personRoot: string, uid: string): Promise<boolean> {
    const { rowCount } = await this.pool.query(`SELECT 1 FROM iam.person_login_uids($1::uuid) AS l(uid) WHERE l.uid <> $2 LIMIT 1`, [
      personRoot,
      uid,
    ]);
    return !!rowCount;
  }

  async hasLiveAccount(personRoot: string): Promise<boolean> {
    const { rowCount } = await this.pool.query(
      `SELECT 1 FROM iam.person_login_uids($1::uuid) AS l(uid) JOIN users u ON u.firebase_uid = l.uid LIMIT 1`,
      [personRoot],
    );
    return !!rowCount;
  }

  async recordRevokeRequested(personRoot: string): Promise<void> {
    await enqueueDomainEvent(this.pool, { event: 'chat_access.revoke_requested', payload: { personRoot } });
  }
}
