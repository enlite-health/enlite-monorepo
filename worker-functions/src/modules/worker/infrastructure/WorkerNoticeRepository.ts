/**
 * WorkerNoticeRepository — Postgres adapter of the caregiver's notices (spec 133, B3; table of migration 629, FORCE ROW LEVEL SECURITY).
 * `withNoticeOwner` is the only place in TypeScript that declares whose notices the transaction may touch. Every query ALSO filters by
 * worker: the policy is the second barrier, not the first. No runtime role can INSERT: the database writes the notices.
 */
import type { Pool, PoolClient } from 'pg';
import { withActorContext } from '@shared/database/actorContext';
import { resolveWorkerByAuthUid } from '@shared/database/resolveWorkerByAuthUid';
import type { DailyNoticePort, ExpiringDocumentCandidate, WorkerNoticePort } from '../application/ports/WorkerNoticePorts';
import type { NoticeDocumentType, NoticeSubject, NoticeVersion, StoredWorkerNotice } from '../domain/WorkerNotice';

const LIST_LIMIT = 200;
const EXPIRY_COLUMNS = `d.criminal_record_expiry::text AS "criminalRecordExpiry", d.insurance_expiry::text AS "insuranceExpiry",
  d.professional_reg_expiry::text AS "professionalRegExpiry"`;

interface NoticeRow {
  id: string; kind: NoticeSubject['kind']; occurred_at: Date; read: boolean; service_id: string; weekday: number | null; on_date: string | null;
  document_type: NoticeDocumentType; document_expires_on: string; shift_request_id: string;
}
type DocumentRow = ExpiringDocumentCandidate['dates'] & { workerId: string; validations: ExpiringDocumentCandidate['validations'] };

/** The CHECKs of the table guarantee the columns of each kind. */
function subjectOf(r: NoticeRow): NoticeSubject {
  switch (r.kind) {
    case 'SHIFT_CHANGED': return { kind: r.kind, serviceId: r.service_id, weekday: r.weekday, onDate: r.on_date };
    case 'DOCUMENT_EXPIRING': return { kind: r.kind, documentType: r.document_type, documentExpiresOn: r.document_expires_on };
    case 'SHIFT_REQUEST_ANSWERED': return { kind: r.kind, shiftRequestId: r.shift_request_id };
  }
}

/** Lasts until the end of the transaction. */
async function withNoticeOwner<T>(client: PoolClient, workerId: string, fn: () => Promise<T>): Promise<T> {
  await client.query(`SELECT set_config('app.notice_worker_id', $1, true)`, [workerId]);
  return fn();
}

export class WorkerNoticeRepository implements WorkerNoticePort<PoolClient> {
  accountOf(client: PoolClient, authUid: string): Promise<{ id: string; status: string } | null> {
    return resolveWorkerByAuthUid(client, authUid);
  }

  list(client: PoolClient, workerId: string): Promise<StoredWorkerNotice[]> {
    return withNoticeOwner(client, workerId, async () => {
      const { rows } = await client.query<NoticeRow>(
        `SELECT id, kind, occurred_at, read_at IS NOT NULL AS read, contracted_service_id AS service_id, weekday, to_char(on_date, 'YYYY-MM-DD') AS on_date,
                document_type, to_char(document_expires_on, 'YYYY-MM-DD') AS document_expires_on, shift_request_id
           FROM worker_notices WHERE worker_id = $1 ORDER BY occurred_at DESC, id LIMIT ${LIST_LIMIT}`,
        [workerId],
      );
      return rows.map((r) => ({ id: r.id, occurredAt: r.occurred_at, read: r.read, subject: subjectOf(r) }));
    });
  }

  exists(client: PoolClient, workerId: string, noticeId: string): Promise<boolean> {
    return withNoticeOwner(client, workerId, async () =>
      (await client.query('SELECT 1 FROM worker_notices WHERE worker_id = $1 AND id = $2', [workerId, noticeId])).rows.length > 0);
  }

  markRead(client: PoolClient, workerId: string, versions: readonly NoticeVersion[]): Promise<number> {
    return withNoticeOwner(client, workerId, async () => {
      const res = await client.query(
        `UPDATE worker_notices n SET read_at = now() FROM unnest($2::uuid[], $3::timestamptz[]) AS seen(id, occurred_at)
          WHERE n.worker_id = $1 AND n.id = seen.id AND n.occurred_at = seen.occurred_at AND n.read_at IS NULL`,
        [workerId, versions.map((v) => v.id), versions.map((v) => v.occurredAt.toISOString())],
      );
      return res.rowCount ?? 0;
    });
  }

  async documentsOf(client: PoolClient, workerId: string): Promise<Omit<ExpiringDocumentCandidate, 'workerId'> | null> {
    const { rows } = await client.query<DocumentRow>(
      `SELECT ${EXPIRY_COLUMNS}, d.document_validations AS validations FROM worker_documents d WHERE d.worker_id = $1`, [workerId]);
    return rows[0] ? candidateOf(rows[0]) : null;
  }
}

function candidateOf({ workerId, validations, ...dates }: DocumentRow): ExpiringDocumentCandidate {
  return { workerId, dates, validations: validations ?? {} };
}

/** The daily step. Each write is its own transaction: the failure of one person does not undo the others. */
export class DailyWorkerNoticeRepository implements DailyNoticePort {
  constructor(private readonly pool: () => Pool) {}

  documentCandidates(today: string, until: string): Promise<ExpiringDocumentCandidate[]> {
    return withActorContext(this.pool(), async (client) => {
      const { rows } = await client.query<DocumentRow>(
        `SELECT d.worker_id AS "workerId", ${EXPIRY_COLUMNS}, d.document_validations AS validations
           FROM worker_documents d JOIN workers w ON w.id = d.worker_id AND w.merged_into_id IS NULL AND w.status <> 'DISABLED'
          WHERE d.criminal_record_expiry BETWEEN $1 AND $2 OR d.insurance_expiry BETWEEN $1 AND $2 OR d.professional_reg_expiry BETWEEN $1 AND $2`,
        [today, until],
      );
      return rows.map(candidateOf);
    });
  }

  noticeDocument(workerId: string, documentType: string, expiresOn: string): Promise<boolean> {
    return withActorContext(this.pool(), async (client) =>
      (await client.query<{ created: boolean }>('SELECT fn_worker_notice_document($1, $2, $3) AS created', [workerId, documentType, expiresOn])).rows[0].created);
  }

  /** No WHERE on purpose: the policies of the table let a DELETE reach only what is older than the retention. */
  discardExpired(): Promise<number> {
    return withActorContext(this.pool(), async (client) => (await client.query('DELETE FROM worker_notices')).rowCount ?? 0);
  }
}
