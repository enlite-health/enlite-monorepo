import type { Pool } from 'pg';
import { DatabaseConnection } from '@shared/database/DatabaseConnection';
import type { RelinkBlockReader } from '../ports/RelinkBlockPorts';

export class PgRelinkBlockReader implements RelinkBlockReader {
  constructor(private readonly pool: Pick<Pool, 'query'> = DatabaseConnection.getInstance().getPool()) {}

  async currentLogin(workerId: string): Promise<string | null> {
    const { rows } = await this.pool.query<{ authUid: string }>(
      `SELECT auth_uid AS "authUid" FROM workers
        WHERE id = $1 AND merged_into_id IS NULL AND deleted_at IS NULL AND status IS DISTINCT FROM 'DISABLED' AND NOT is_test`,
      [workerId],
    );
    return rows[0]?.authUid ?? null;
  }
}
