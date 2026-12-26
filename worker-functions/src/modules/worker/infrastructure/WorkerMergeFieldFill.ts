/**
 * WorkerMergeFieldFill — what the survivor of a merge inherits from the absorbed worker, column by column.
 *
 * Empty means the same as in fn_worker_missing_fields_of (the owner of completeness): NULL, '' or an empty list. An encrypted column is
 * never the ciphertext of an empty text: KMSEncryptionService.encrypt('') returns null, and older writers left ''.
 */

import type { PoolClient } from 'pg';

/** document_type is here because a document number without a type is refused (check_document_type_required, migration 026). */
const TEXT_COLUMNS = [
  'first_name_encrypted', 'last_name_encrypted', 'sex_encrypted', 'gender_encrypted', 'birth_date_encrypted',
  'document_number_encrypted', 'document_type', 'languages_encrypted', 'profile_photo_url_encrypted', 'linkedin_url_encrypted',
  'sexual_orientation_encrypted', 'race_encrypted', 'religion_encrypted', 'weight_kg_encrypted', 'height_cm_encrypted',
  'profession', 'occupation', 'knowledge_level', 'title_certificate', 'years_experience',
] as const;
const LIST_COLUMNS = ['experience_types', 'preferred_types', 'preferred_age_range', 'hobbies', 'diagnostic_preferences'] as const;
/** All three are carried, each on its own like any other column: copying only lgpd_consent_at would leave terms and privacy behind. */
const CONSENT_COLUMNS = ['lgpd_consent_at', 'terms_accepted_at', 'privacy_accepted_at'] as const;

/** SQL of the value of `column` in alias `s` (survivor) or `a` (absorbed), with every form of empty turned into NULL. */
const VALUE: ReadonlyArray<{ column: string; of: (alias: 's' | 'a') => string }> = [
  ...TEXT_COLUMNS.map((column) => ({ column, of: (alias: 's' | 'a') => `NULLIF(${alias}.${column}, '')` })),
  ...LIST_COLUMNS.map((column) => ({ column, of: (alias: 's' | 'a') => `NULLIF(${alias}.${column}, '{}')` })),
  ...CONSENT_COLUMNS.map((column) => ({ column, of: (alias: 's' | 'a') => `${alias}.${column}` })),
];

type Columns = readonly string[];
/** Every column of the rule. A caller may narrow it, never widen it. */
export const MERGE_FILL_COLUMNS: Columns = VALUE.map(({ column }) => column);

const inherits = (column: string, columns: Columns): string =>
  (columns.includes(column) ? `(NULLIF(s.${column}, '') IS NULL AND NULLIF(a.${column}, '') IS NOT NULL)` : 'FALSE');

const ruleOf = (columns: Columns) => VALUE.filter(({ column }) => columns.includes(column));

/** With both sides empty the survivor stays as it is; the last two terms only matter then. */
const fillSql = (columns: Columns): string =>
  ruleOf(columns).map(({ column, of }) => `${column} = COALESCE(${of('s')}, ${of('a')}, s.${column}, a.${column})`).join(',\n       ');

/** The columns `fillEmptyWorkerFields` would fill now. Reads only; `FOR UPDATE` is for the caller about to write. */
export async function readFillableWorkerFields(
  client: Pick<PoolClient, 'query'>,
  survivorId: string,
  absorbedId: string,
  columns: Columns = MERGE_FILL_COLUMNS,
  lock: '' | 'FOR UPDATE' = '',
): Promise<string[]> {
  const cases = ruleOf(columns).map(({ column, of }) => `CASE WHEN ${of('s')} IS NULL AND ${of('a')} IS NOT NULL THEN '${column}' END`);
  if (cases.length === 0) return [];
  const { rows } = await client.query<{ fields_filled: string[] }>(
    `SELECT ARRAY_REMOVE(ARRAY[
       ${cases.join(',\n       ')}
     ], NULL) AS fields_filled
     FROM workers s, workers a
     WHERE s.id = $1 AND a.id = $2
     ${lock}`,
    [survivorId, absorbedId],
  );
  return rows[0]?.fields_filled ?? [];
}

/**
 * Fills what the survivor has empty with the value of the absorbed worker and returns the names of the filled columns.
 * NEVER overwrites a real value of the survivor. A blind index follows the value it was computed from, never its own emptiness.
 * With `columns`, only those are touched, and data_sources stays as it is (gaining 'talent_search' queues a WhatsApp, migration 060).
 */
export async function fillEmptyWorkerFields(
  client: PoolClient,
  survivorId: string,
  absorbedId: string,
  columns: Columns = MERGE_FILL_COLUMNS,
): Promise<{ fieldsFilled: string[] }> {
  // Before the UPDATE: afterwards the survivor is no longer empty and nothing would be reported.
  const fieldsFilled = await readFillableWorkerFields(client, survivorId, absorbedId, columns, 'FOR UPDATE');
  if (ruleOf(columns).length === 0) return { fieldsFilled };

  // shortcut: a name with one half from each account gets the union of the two indexes, so it is also found by the unused half of the
  // absorbed name; recompute it from the plain names if that ever matters (needs KMS inside the transaction).
  await client.query(
    `UPDATE workers s
     SET
       ${fillSql(columns)},
       name_trgm_bidx = CASE
         WHEN ${inherits('first_name_encrypted', columns)} OR ${inherits('last_name_encrypted', columns)}
           THEN NULLIF(ARRAY(SELECT DISTINCT unnest(s.name_trgm_bidx || a.name_trgm_bidx) ORDER BY 1), '{}')
         ELSE s.name_trgm_bidx END,
       sex_bidx       = CASE WHEN ${inherits('sex_encrypted', columns)} THEN a.sex_bidx ELSE s.sex_bidx END,
       languages_bidx = CASE WHEN ${inherits('languages_encrypted', columns)} THEN a.languages_bidx ELSE s.languages_bidx END,
       ${columns === MERGE_FILL_COLUMNS ? "data_sources = ARRAY(SELECT DISTINCT unnest(COALESCE(s.data_sources, '{}') || COALESCE(a.data_sources, '{}')))," : ''}
       updated_at = NOW()
     FROM workers a
     WHERE s.id = $1
       AND a.id = $2`,
    [survivorId, absorbedId],
  );

  return { fieldsFilled };
}
