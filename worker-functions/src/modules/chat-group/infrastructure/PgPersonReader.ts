/** Query in the caller's database context, and the person behind a login. Base of the chat-group SQL readers. */
import type { Pool, QueryResultRow } from 'pg';
import { withActorContext } from '@shared/database/actorContext';

export abstract class PgPersonReader {
  constructor(protected readonly db: Pool) {}

  protected async rows<T extends QueryResultRow>(sql: string, values: unknown[]): Promise<T[]> {
    return withActorContext(this.db, async (client) => (await client.query<T>(sql, values)).rows);
  }

  async findPersonId(uid: string): Promise<string | null> {
    const [row] = await this.rows<{ id: string | null }>(`SELECT iam.person_root(iam.resolve_person('firebase', $1)) AS id`, [uid]);
    return row?.id ?? null;
  }
}
