/**
 * WorkerMergeDocumentFill — the documents the survivor of a merge inherits from the absorbed worker, and how the undo gives them back.
 *
 * worker_documents has one row per worker, so the reparent deletes the row of the absorbed one when the survivor already has a row. This
 * runs before it. Empty means the same as in fn_worker_missing_fields_of: NULL, '' or an empty list. The files stay where they are in
 * the bucket: the path keeps the id of the absorbed worker, and findAbsorbedWorkerIds lets the survivor open and delete it.
 */

import type { PoolClient } from 'pg';
import { computeDocumentsStatus, getRequiredColumns } from '../application/workerDocumentPolicy';

/** Key in document_validations; the column of the file is `<slug>_url`. */
const SLUGS = [
  'resume_cv', 'identity_document', 'identity_document_back', 'criminal_record', 'professional_registration', 'liability_insurance',
  'monotributo_certificate', 'at_certificate', 'apto_psicofisico', 'analitico_universitario', 'carta_recomendacion',
] as const;
type Slug = (typeof SLUGS)[number];
const EXPIRY: Partial<Record<Slug, string>> = {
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
const urlOf = (slug: Slug): string => `${slug}_url`;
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

  const inherited = SLUGS.filter((slug) => !survivor[urlOf(slug)] && absorbed[urlOf(slug)]);
  const inheritsList = listOf(survivor).length === 0 && listOf(absorbed).length > 0;
  // An imported account may have the date without the file. A date never goes to a file it does not belong to.
  const expiries = SLUGS.filter((slug) => {
    const expiry = EXPIRY[slug];
    return expiry && !survivor[urlOf(slug)] && absorbed[expiry] && (inherited.includes(slug) || !survivor[expiry]);
  }).map((slug) => EXPIRY[slug] as string);

  const columns = [...inherited.map(urlOf), ...(inheritsList ? [LIST] : []), ...expiries];
  if (columns.length === 0) return [];

  let status = survivor.documents_status as string;
  if (inherited.length > 0 || inheritsList) {
    const after = { ...survivor, ...Object.fromEntries(inherited.map((slug) => [urlOf(slug), absorbed[urlOf(slug)]])) };
    status = statusOf(after);
    // The review is of the whole set. It holds only when the survivor contributes no file and no review of its own.
    const wholeSet = !SLUGS.some((slug) => survivor[urlOf(slug)]) && listOf(survivor).length === 0 && !survivor.reviewed_at;
    if (wholeSet) {
      columns.push(...REVIEW);
      if (REVIEW_VERDICTS.includes(absorbed.documents_status as string)) status = absorbed.documents_status as string;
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

/** Two values of a snapshot are the same when their JSON is: that is how the snapshot stored them. */
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/**
 * Undo: takes from the survivor the documents this merge gave it, unless the column changed since. Returns whether it took any, so
 * that the caller recalculates the status of the survivor. `absorbedRow` is the row of the absorbed worker in the snapshot.
 */
export async function takeBackInheritedDocuments(
  client: PoolClient,
  params: { mergeAuditId: bigint | number; survivorId: string; absorbedRow: Row | undefined },
): Promise<boolean> {
  const { mergeAuditId, survivorId, absorbedRow } = params;
  if (!absorbedRow) return false;
  const audit = await client.query<{ fields_filled: string[] | null }>(
    `SELECT fields_filled FROM worker_merge_audit WHERE id = $1`, [mergeAuditId]);
  const filled = (audit.rows[0]?.fields_filled ?? [])
    .filter((name) => name.startsWith(AUDIT_PREFIX)).map((name) => name.slice(AUDIT_PREFIX.length));
  if (filled.length === 0) return false;
  const survivor = (await lockRows(client, [survivorId])).get(survivorId);
  if (!survivor) return false;

  const unchanged = (column: string): boolean => filled.includes(column) && same(survivor[column], absorbedRow[column]);
  const slugs = SLUGS.filter((slug) => unchanged(urlOf(slug)));
  // A date recorded with a file that was replaced since belongs to the new file.
  const expiries = SLUGS.filter((slug) => {
    const expiry = EXPIRY[slug];
    return expiry && unchanged(expiry) && (slugs.includes(slug) || !filled.includes(urlOf(slug)));
  }).map((slug) => EXPIRY[slug] as string);
  const cleared = [
    ...slugs.map(urlOf), ...expiries,
    ...(unchanged('reviewed_at') ? REVIEW : []), ...(unchanged('last_uploaded_at') ? UPLOAD : []),
  ];
  const clearsList = unchanged(LIST);
  if (cleared.length === 0 && !clearsList) return false;

  const after = { ...survivor, ...Object.fromEntries(cleared.map((column) => [column, null])) };
  await client.query(
    `UPDATE worker_documents
        SET ${[...cleared.map((column) => `${column} = NULL`), ...(clearsList ? [`${LIST} = '{}'`] : [])].join(', ')},
            documents_status = $2,
            document_validations = document_validations - $3::text[]
      WHERE worker_id = $1`,
    [survivorId, slugs.length > 0 ? statusOf(after) : survivor.documents_status, slugs],
  );
  return true;
}
