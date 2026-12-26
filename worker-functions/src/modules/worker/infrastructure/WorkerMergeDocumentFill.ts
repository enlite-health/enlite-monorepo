/**
 * WorkerMergeDocumentFill — the documents the survivor of a merge inherits from the absorbed worker, and how the undo gives them back.
 *
 * worker_documents has one row per worker, so the reparent deletes the row of the absorbed one when the survivor already has a row. This
 * runs before it. Empty means the same as in fn_worker_missing_fields_of: NULL, '' or an empty list. The files stay where they are in
 * the bucket: the path keeps the id of the absorbed worker, and findAbsorbedWorkerIds lets the survivor open and delete it.
 */

import type { PoolClient } from 'pg';
import { computeDocumentsStatus, getRequiredColumns } from '../application/workerDocumentPolicy';
import { DOCUMENT_TYPES, type DocumentType } from '../domain/WorkerDocuments';

const EXPIRY: Partial<Record<DocumentType, string>> = {
  criminal_record: 'criminal_record_expiry',
  liability_insurance: 'insurance_expiry',
  professional_registration: 'professional_reg_expiry',
};
const LIST = 'additional_certificates_urls';
/** These speak of the whole row, not of one file. */
const REVIEW = ['review_notes', 'reviewed_by', 'reviewed_at', 'submitted_at', 'resubmitted_at'] as const;
const UPLOAD = ['last_uploaded_by_admin_id', 'last_uploaded_by_admin_email', 'last_uploaded_at'] as const;
const REVIEW_VERDICTS = ['under_review', 'approved', 'rejected'];

/** How a column of worker_documents is named in worker_merge_audit.fields_filled. The undo only touches what is listed there. */
const AUDIT_PREFIX = 'worker_documents.';

type Row = Record<string, unknown>;
const urlOf = (slug: DocumentType): string => `${slug}_url`;
const listOf = (row: Row): unknown[] => (row[LIST] as unknown[] | null) ?? [];
const statusOf = (row: Row): string =>
  computeDocumentsStatus(getRequiredColumns(row.worker_profession as string | null).map((column) => row[column]));

async function lockRows(client: PoolClient, workerIds: string[]): Promise<Map<string, Row>> {
  const { rows } = await client.query<Row>(
    `SELECT d.*, w.profession AS worker_profession
       FROM worker_documents d JOIN workers w ON w.id = d.worker_id
      WHERE d.worker_id = ANY($1::uuid[]) ORDER BY d.worker_id FOR UPDATE OF d`,
    [workerIds],
  );
  return new Map(rows.map((row) => [row.worker_id as string, row]));
}

/**
 * Copies to the survivor every document it has empty, with what belongs to that file (expiry date and validation). NEVER replaces a
 * document of the survivor. Call it after fillEmptyWorkerFields: the required documents depend on the profession.
 */
export async function fillEmptyWorkerDocuments(client: PoolClient, survivorId: string, absorbedId: string): Promise<string[]> {
  const rows = await lockRows(client, [survivorId, absorbedId]);
  const survivor = rows.get(survivorId);
  const absorbed = rows.get(absorbedId);
  if (!survivor || !absorbed) return []; // with no row on the survivor, the reparent moves the whole row

  const inherited = DOCUMENT_TYPES.filter((slug) => !survivor[urlOf(slug)] && absorbed[urlOf(slug)]);
  const inheritsList = listOf(survivor).length === 0 && listOf(absorbed).length > 0;
  // An imported account may have the date without the file. A date never goes to a file it does not belong to: with the file comes
  // its own date, even when it is empty.
  const expiries = DOCUMENT_TYPES.filter((slug) => {
    const expiry = EXPIRY[slug];
    if (!expiry || survivor[urlOf(slug)]) return false;
    return inherited.includes(slug) ? absorbed[expiry] || survivor[expiry] : absorbed[expiry] && !survivor[expiry];
  }).map((slug) => EXPIRY[slug] as string);

  const columns = [...inherited.map(urlOf), ...(inheritsList ? [LIST] : []), ...expiries];
  if (columns.length === 0) return [];

  let status = survivor.documents_status as string;
  if (inherited.length > 0 || inheritsList) {
    const after = { ...survivor, ...Object.fromEntries(inherited.map((slug) => [urlOf(slug), absorbed[urlOf(slug)]])) };
    status = statusOf(after);
    // The review is of the whole set. It holds only when the survivor contributes no file and no review of its own.
    const wholeSet = !DOCUMENT_TYPES.some((slug) => survivor[urlOf(slug)]) && listOf(survivor).length === 0 && !survivor.reviewed_at;
    if (wholeSet) {
      columns.push(...REVIEW);
      const verdict = absorbed.documents_status as string;
      // The two accounts may have different professions: nobody approved the survivor without a document it needs.
      if (REVIEW_VERDICTS.includes(verdict) && (verdict !== 'approved' || status === 'submitted')) status = verdict;
    }
    if (!survivor.last_uploaded_at) columns.push(...UPLOAD);
  }

  await client.query(
    `UPDATE worker_documents s
        SET ${columns.map((column) => `${column} = a.${column}`).join(', ')},
            documents_status = $3,
            document_validations = (COALESCE(s.document_validations, '{}') - $4::text[]) || (
              SELECT COALESCE(jsonb_object_agg(v.key, v.value), '{}')
                FROM jsonb_each(a.document_validations) v WHERE v.key = ANY($4::text[]))
       FROM worker_documents a
      WHERE s.worker_id = $1 AND a.worker_id = $2`,
    [survivorId, absorbedId, status, inherited],
  );
  return columns.map((column) => AUDIT_PREFIX + column);
}

/** The snapshot stores the rows of the absorbed worker as JSON, with timestamps in milliseconds: values are compared in that form. */
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const sameInstant = (a: unknown, b: unknown): boolean =>
  (a ? new Date(a as string).getTime() : null) === (b ? new Date(b as string).getTime() : null);

/** The documents row of the survivor before the merge, for the snapshot. As JSON text of the database, so every value is exact. */
export async function documentsRowForSnapshot(client: PoolClient, survivorId: string): Promise<Row | null> {
  const { rows } = await client.query<{ row: Row }>(`SELECT to_jsonb(d) AS row FROM worker_documents d WHERE worker_id = $1`, [survivorId]);
  return rows[0]?.row ?? null;
}

/**
 * Undo: gives the survivor back what this merge changed in its documents row (`before`), except what changed since. A review made after
 * the merge is never overwritten. Returns whether anything changed, so that the caller recalculates the status of the survivor.
 */
export async function takeBackInheritedDocuments(
  client: PoolClient,
  params: { mergeAuditId: bigint | number; survivorId: string; absorbedRow: Row | undefined; before: Row | null | undefined },
): Promise<boolean> {
  const { mergeAuditId, survivorId, absorbedRow, before } = params;
  if (!absorbedRow || !before) return false; // without a row of the survivor before the merge, nothing was filled
  const audit = await client.query<{ fields_filled: string[] | null }>(
    `SELECT fields_filled FROM worker_merge_audit WHERE id = $1`, [mergeAuditId]);
  const filled = (audit.rows[0]?.fields_filled ?? [])
    .filter((name) => name.startsWith(AUDIT_PREFIX)).map((name) => name.slice(AUDIT_PREFIX.length));
  if (filled.length === 0) return false;
  const survivor = (await lockRows(client, [survivorId])).get(survivorId);
  if (!survivor) return false;

  const unchanged = (column: string): boolean => filled.includes(column) && same(survivor[column], absorbedRow[column]);
  const slugs = DOCUMENT_TYPES.filter((slug) => unchanged(urlOf(slug)));
  // A date recorded with a file that was replaced since belongs to the new file.
  const expiries = DOCUMENT_TYPES.filter((slug) => {
    const expiry = EXPIRY[slug];
    return expiry && unchanged(expiry) && (slugs.includes(slug) || !filled.includes(urlOf(slug)));
  }).map((slug) => EXPIRY[slug] as string);
  const reviewLeft = filled.includes('reviewed_at') ? absorbedRow.reviewed_at : before.reviewed_at;
  const reviewedSince = !sameInstant(survivor.reviewed_at, reviewLeft);
  const restored = [
    ...slugs.map(urlOf), ...expiries, ...(unchanged(LIST) ? [LIST] : []),
    ...(reviewedSince ? [] : REVIEW.filter(unchanged)), ...(unchanged('last_uploaded_at') ? UPLOAD : []),
  ];

  const after = { ...survivor, ...Object.fromEntries(restored.map((column) => [column, before[column]])) };
  const sameFiles = DOCUMENT_TYPES.every((slug) => same(after[urlOf(slug)], before[urlOf(slug)])) && same(after[LIST], before[LIST]);
  let status = survivor.documents_status as string;
  // The old verdict is about the old files: with a file uploaded since, the status is computed as in any upload.
  if (!reviewedSince) status = sameFiles ? (before.documents_status as string) : statusOf(after);

  await client.query(
    `UPDATE worker_documents d
        SET ${[...restored.map((column) => `${column} = b.${column}`), 'documents_status = $3'].join(', ')},
            document_validations = (COALESCE(d.document_validations, '{}') - $4::text[]) || (
              SELECT COALESCE(jsonb_object_agg(v.key, v.value), '{}')
                FROM jsonb_each(b.document_validations) v WHERE v.key = ANY($4::text[]))
       FROM jsonb_populate_record(NULL::worker_documents, $2::jsonb) b
      WHERE d.worker_id = $1`,
    [survivorId, JSON.stringify(before), status, slugs],
  );
  return true;
}
