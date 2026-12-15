/**
 * db-test-helper.ts
 *
 * Direct DB access helpers for integration E2E tests.
 * Uses `docker exec enlite-postgres psql` to run SQL without adding `pg`
 * as a frontend dependency (the same approach as admin-patient-detail-integration.e2e.ts).
 *
 * Connection target: enlite_e2e database on the Docker enlite-postgres container.
 *
 * Extended helpers for eligibility / postularse-modal tests live in:
 *   e2e/helpers/eligibility-worker-helper.ts  (400-line budget kept separately)
 */

import { execSync } from 'child_process';

// Cópia deliberada: nenhum helper de e2e/ importa de src/ (padrão do diretório, medido por grep). Dono: ADMISSION_FUNNEL_STATUSES
// em src/domain/entities/patientEnums.ts (= PRE_CARE da trava do diagnóstico, PatientCompleteness.ts do backend).
const PRE_CARE_STATUSES = ['SOLICITANTE', 'PENDING_ADMISSION', 'ADMISSION'];

// ── Constants ───────────────────────────────────────────────────────────────

// `E2E_PG_CONTAINER` permite apontar para um stack isolado por projeto docker (`docker compose -p`)
// quando outra worktree ocupa o `enlite-postgres` — default inalterado (CI e uso local comum).
const CONTAINER = process.env.E2E_PG_CONTAINER || 'enlite-postgres';
const DB_USER = 'enlite_admin';
const DB_NAME = 'enlite_e2e';

// ── Internal helpers ────────────────────────────────────────────────────────

/** Runs a SQL string inside the Docker container. Returns stdout. */
function runSQL(sql: string): string {
  const escaped = sql.replace(/'/g, "'\\''");
  try {
    return execSync(
      `docker exec ${CONTAINER} psql -U ${DB_USER} -d ${DB_NAME} -c '${escaped}'`,
      { stdio: 'pipe' },
    ).toString();
  } catch (err: any) {
    throw new Error(`DB error: ${err.stderr?.toString() ?? err.message}`);
  }
}

// ── Public API ──────────────────────────────────────────────────────────────

export interface InsertTestPatientOpts {
  status?: string;
  firstName?: string;
  lastName?: string;
  diagnosis?: string;
  dependencyLevel?: string;
  withAddress?: boolean;
  addressLat?: number;
  addressLng?: number;
  /** Spec 014 (US-D1/SUP-D1): `POST /activate` agora também exige consentimento + cobertura
   * informada (o checklist de completude usa o MESMO critério do gate). Omitido = como antes
   * (null nos dois) — passe true/uma string quando o teste for ATIVAR o paciente. */
  hasConsent?: boolean;
  insuranceInformed?: string;
  /**
   * Diagnóstico CID-11 ATIVO sintético em `patient_diagnoses` (pedido do Javier: ENTRAR em atendimento — e ativar
   * recrutamento — a partir de um estágio pré-atendimento exige ≥1). Default = status pré-atendimento (SOLICITANTE,
   * PENDING_ADMISSION, ADMISSION): quem semeia paciente nesses estágios quase sempre vai ativá-lo/movê-lo, e esses
   * testes medem OUTRA coisa. Passe `false` para provar a TRAVA. O título é sintético: nenhum texto clínico real.
   */
  withDiagnosis?: boolean;
}

export interface InsertTestPatientResult {
  patientId: string;
  addressId: string | null;
}

/**
 * Inserts a test patient (and optionally one primary address) directly into
 * the DB. Uses a unique `clickup_task_id` suffix to avoid collisions.
 */
export function insertTestPatient(
  opts: InsertTestPatientOpts = {},
): InsertTestPatientResult {
  const {
    status = 'ACTIVE',
    firstName = 'IntegTest',
    lastName = `Patient${Date.now()}`,
    diagnosis = 'TEA leve',
    dependencyLevel = 'SEVERE',
    withAddress = false,
    addressLat = -34.6037,
    addressLng = -58.3816,
    hasConsent,
    insuranceInformed,
    withDiagnosis = PRE_CARE_STATUSES.includes(status),
  } = opts;

  const clickupTaskId = `E2E-INT-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

  runSQL(`
    INSERT INTO patients (
      clickup_task_id, first_name, last_name, status,
      diagnosis, dependency_level, country, created_at, updated_at
    ) VALUES (
      '${clickupTaskId}',
      '${firstName}',
      '${lastName}',
      '${status}',
      '${diagnosis}',
      '${dependencyLevel}',
      'AR',
      NOW(), NOW()
    )
  `);

  const idRow = runSQL(
    `SELECT id FROM patients WHERE clickup_task_id = '${clickupTaskId}'`,
  );
  const patientId = extractUUID(idRow);
  if (!patientId) {
    throw new Error(`Could not find patient after insert (clickup_task_id=${clickupTaskId})`);
  }

  // Spec 014: só grava quando o CALLER pediu — omitido mantém o comportamento de antes (null).
  if (hasConsent !== undefined || insuranceInformed !== undefined) {
    const sets: string[] = [];
    if (hasConsent !== undefined) sets.push(`has_consent = ${hasConsent}`);
    if (insuranceInformed !== undefined) sets.push(`insurance_informed = '${insuranceInformed}'`);
    runSQL(`UPDATE patients SET ${sets.join(', ')} WHERE id = '${patientId}'`);
  }

  if (withDiagnosis) {
    runSQL(`
      INSERT INTO patient_diagnoses (
        patient_id, terminology_system, concept_uri, concept_code, concept_title, concept_language,
        concept_group, catalog_release, source, is_primary, active, created_by, updated_by
      ) VALUES (
        '${patientId}', 'ICD-11', 'http://id.who.int/icd/release/11/e2e-sintetico/6A02', '6A02',
        'Diagnóstico sintético e2e', 'es', '06', '2026-01', 'PANEL', true, true, 'e2e', 'e2e'
      )
    `);
  }

  let addressId: string | null = null;

  if (withAddress) {
    runSQL(`
      INSERT INTO patient_addresses (
        patient_id, address_formatted, address_raw,
        lat, lng, display_order, source, created_at, updated_at
      ) VALUES (
        '${patientId}',
        'Av. Corrientes 1234, CABA, AR',
        'Av. Corrientes 1234, CABA',
        ${addressLat},
        ${addressLng},
        1,
        'manual',
        NOW(), NOW()
      )
    `);

    const addrRow = runSQL(
      `SELECT id FROM patient_addresses WHERE patient_id = '${patientId}' LIMIT 1`,
    );
    addressId = extractUUID(addrRow);
  }

  return { patientId, addressId };
}

/**
 * Deletes all job_postings, patient_addresses and the patient itself for a
 * given patientId. Safe to call even if no rows exist or patientId is empty.
 */
export function cleanupTestPatient(patientId: string): void {
  if (!patientId || patientId === 'undefined') return;
  runSQL(`DELETE FROM job_postings WHERE patient_id = '${patientId}'`);
  // Migration 330: serviço contratado aponta para o endereço (FK) — sai antes do endereço.
  runSQL(`DELETE FROM patient_contracted_services WHERE patient_id = '${patientId}'`);
  runSQL(`DELETE FROM patient_addresses WHERE patient_id = '${patientId}'`);
  runSQL(`DELETE FROM patients WHERE id = '${patientId}'`);
}

export interface JobPostingRow {
  id: string;
  status: string;
  patient_id: string | null;
  patient_address_id: string | null;
  schedule: unknown;
  title: string;
  /** ISO timestamp string from Postgres timestamptz, or null. */
  published_at: string | null;
  /** ISO timestamp string from Postgres timestamptz, or null. */
  closes_at: string | null;
}

/** Fetches a job_posting row directly from the DB for assertion purposes. */
export function getVacancyById(id: string): JobPostingRow | null {
  const out = runSQL(
    `SELECT id, status, patient_id, patient_address_id, schedule::text AS schedule, title,
            published_at, closes_at
     FROM job_postings
     WHERE id = '${id}'`,
  );
  const lines = out.split('\n').filter(l => l.trim());
  // psql output: header + separator + data rows + count row
  // Find the data line (after the "---" separator)
  const sepIdx = lines.findIndex(l => l.startsWith('-'));
  if (sepIdx === -1) return null;
  const dataLine = lines[sepIdx + 1];
  if (!dataLine || dataLine.includes('(0 rows)')) return null;

  const parts = dataLine.split('|').map(s => s.trim());
  return {
    id: parts[0] ?? '',
    status: parts[1] ?? '',
    patient_id: parts[2] || null,
    patient_address_id: parts[3] || null,
    schedule: parts[4] || null,
    title: parts[5] ?? '',
    published_at: parts[6] || null,
    closes_at: parts[7] || null,
  };
}

/** Cleans up vacancies left by an integration test by id list. */
export function cleanupVacancies(ids: string[]): void {
  if (ids.length === 0) return;
  const idList = ids.map((id) => `'${id}'`).join(',');
  runSQL(`DELETE FROM job_postings WHERE id IN (${idList})`);
}

/**
 * Recua `updated_at` de uma vaga por N dias — para testes de "Última edición" que
 * comparam o texto exibido ANTES/DEPOIS de um save: `formatDateTime` mostra só até o
 * minuto, então sem recuar o "antes" um round-trip local (segundos) faz o texto bater
 * por granularidade, não por falta de persistência.
 *
 * `job_postings` tem o trigger `update_job_postings_updated_at` (BEFORE UPDATE) que força
 * `NEW.updated_at = NOW()` em QUALQUER UPDATE — sem desligar, o `UPDATE` abaixo "funciona"
 * sem erro, mas o trigger sobrescreve o valor de volta para agora antes de gravar (medido:
 * a coluna ficava inalterada). Desliga → recua → religa, no mesmo `runSQL` (uma conexão).
 */
export function backdateVacancyUpdatedAt(id: string, days: number): void {
  runSQL(
    `ALTER TABLE job_postings DISABLE TRIGGER update_job_postings_updated_at; ` +
      `UPDATE job_postings SET updated_at = now() - interval '${days} day' WHERE id = '${id}'; ` +
      `ALTER TABLE job_postings ENABLE TRIGGER update_job_postings_updated_at;`,
  );
}

export interface InsertTestWorkerOpts {
  /** 'M' | 'F' — clear-text. Helper handles the KMS-testMode base64 encode. */
  sex?: 'M' | 'F' | null;
  occupation?: 'AT' | 'CAREGIVER' | 'NURSE' | 'KINESIOLOGIST' | 'PSYCHOLOGIST' | null;
  firstName?: string;
  lastName?: string;
  phone?: string;
  lat?: number | null;
  lng?: number | null;
  /** Defaults to REGISTERED — the only status that passes the matchmaking SQL. */
  status?: 'REGISTERED' | 'INCOMPLETE_REGISTER' | 'DISABLED';
  /**
   * `whatsapp_phone_encrypted` (rodada 3, modal do prestador quadro C) — SINTÉTICO, base64 do
   * texto claro (mesma convenção de `enc()` abaixo). `null`/omitido = coluna fica NULL, e a linha
   * do WhatsApp no modal desaparece (é o caso que prova a célula `worker_contact:read` funciona).
   */
  whatsappPhone?: string | null;
  /**
   * Vínculo verificável (spec 106, D217 C1): `true` (padrão) grava `terms_accepted_at = NOW()` — sem isso o convite de
   * vaga (individual, reenvio e automático) é recusado com `NO_VERIFIABLE_LINK`. Passe `false` para o caso negativo.
   * O telefone padrão já é `+54911…` e o país `'AR'` (C2).
   */
  verifiableLink?: boolean;
}

/**
 * Inserts a test worker (and optionally a worker_location row) directly into
 * the DB. Designed for matchmaking integration specs. PII fields are written
 * with base64-of-utf8 since `KMSEncryptionService` in test mode just decodes
 * base64 on `decrypt()` (USE_KMS_ENCRYPTION=false / NODE_ENV=test).
 */
export function insertTestWorker(opts: InsertTestWorkerOpts = {}): string {
  const {
    sex = null,
    occupation = null,
    firstName = `WMatch${Date.now()}`,
    lastName = 'IntegTest',
    phone = `+5491100000${String(Math.floor(Math.random() * 100000)).padStart(5, '0')}`,
    lat = null,
    lng = null,
    status = 'REGISTERED',
    whatsappPhone = null,
    verifiableLink = true,
  } = opts;

  const enc = (v: string | null) =>
    v == null ? 'NULL' : `'${Buffer.from(v, 'utf8').toString('base64')}'`;

  const uniq = `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  const authUid = `e2e-match-${uniq}`;
  const email = `e2e.match.${uniq}@test.local`;
  runSQL(`
    INSERT INTO workers (
      auth_uid, email, phone, status, country, occupation,
      first_name_encrypted, last_name_encrypted, sex_encrypted, whatsapp_phone_encrypted,
      terms_accepted_at, created_at, updated_at
    ) VALUES (
      '${authUid}',
      '${email}',
      '${phone}',
      '${status}',
      'AR',
      ${occupation ? `'${occupation}'` : 'NULL'},
      ${enc(firstName)},
      ${enc(lastName)},
      ${enc(sex)},
      ${enc(whatsappPhone)},
      ${verifiableLink ? 'NOW()' : 'NULL'},
      NOW(), NOW()
    )
  `);

  const idRow = runSQL(`SELECT id FROM workers WHERE phone = '${phone}'`);
  const workerId = extractUUID(idRow);
  if (!workerId) throw new Error(`Could not find worker after insert (phone=${phone})`);

  // Sempre cria row em worker_service_areas (fonte canônica do endereço do
  // worker, consolidada via migrations 158/159/160 — 2026-05-06).
  // lat/lng nullable: workers sem coords entram como "distance unknown" no match.
  runSQL(`
    INSERT INTO worker_service_areas (
      worker_id, country, latitude, longitude, radius_km, created_at, updated_at
    ) VALUES (
      '${workerId}', 'AR',
      ${lat !== null ? lat : 'NULL'},
      ${lng !== null ? lng : 'NULL'},
      20, NOW(), NOW()
    )
  `);
  return workerId;
}

/** Deletes a worker row (worker_service_areas and worker_job_applications cascade). */
export function cleanupTestWorker(workerId: string): void {
  if (!workerId || workerId === 'undefined') return;
  runSQL(`DELETE FROM worker_job_applications WHERE worker_id = '${workerId}'`);
  runSQL(`DELETE FROM worker_service_areas WHERE worker_id = '${workerId}'`);
  runSQL(`DELETE FROM workers WHERE id = '${workerId}'`);
}

export interface InsertBaseVacancyOpts {
  patientId: string;
  patientAddressId: string;
  caseNumber: number;
  /** Default 'AT'. Pass `null` to leave NULL. */
  requiredProfessions?: string[] | null;
  /** Default null. */
  requiredSex?: 'M' | 'F' | 'BOTH' | null;
  /** Default 'PENDING_ACTIVATION'. Use 'SEARCHING' to enable the funnel. */
  status?: string;
  /** Default true (mirrors migration 168 default — vacancy is draft until
   *  Talentum publish flips it). Pass `false` to simulate an already-published
   *  vacancy (post-publish-flow). */
  isDraft?: boolean;
  /** Default `'NOW()'` (CI inalterado). Expressão SQL para o `updated_at` (2ª
   *  posição do `NOW(), NOW()` do INSERT) — usada só pela sabotagem de
   *  precisão da "última ação" (DX-3.14), que nasce a vaga com `updated_at`
   *  recuado para provar que a fonte não é essa coluna. */
  updatedAtSql?: string;
}

/**
 * Inserts a minimal base job_posting so the patient surfaces in
 * `/api/admin/vacancies/cases-for-select` (which INNER JOINs job_postings).
 * Use it in `beforeAll` of an integration spec that needs the case-select
 * dropdown to expose a freshly seeded patient.
 */
export function insertBaseVacancy(opts: InsertBaseVacancyOpts): string {
  const {
    patientId,
    patientAddressId,
    caseNumber,
    requiredProfessions = ['AT'],
    requiredSex = null,
    status = 'PENDING_ACTIVATION',
    isDraft = true,
    updatedAtSql = 'NOW()',
  } = opts;

  const professionsSql =
    requiredProfessions === null
      ? 'NULL'
      : `ARRAY[${requiredProfessions.map((p) => `'${p}'`).join(',')}]::varchar[]`;
  const sexSql = requiredSex === null ? 'NULL' : `'${requiredSex}'`;

  runSQL(`
    INSERT INTO job_postings (
      vacancy_number, case_number, title, description,
      patient_id, patient_address_id,
      required_professions, required_sex, providers_needed,
      status, is_draft, country, created_at, updated_at
    ) VALUES (
      nextval('job_postings_vacancy_number_seq'),
      ${caseNumber},
      'CASO ${caseNumber}-base',
      '',
      '${patientId}',
      '${patientAddressId}',
      ${professionsSql},
      ${sexSql},
      1,
      '${status}',
      ${isDraft},
      'AR',
      NOW(), ${updatedAtSql}
    )
  `);

  const idRow = runSQL(
    `SELECT id FROM job_postings WHERE patient_id = '${patientId}' AND case_number = ${caseNumber} ORDER BY created_at DESC LIMIT 1`,
  );
  const id = extractUUID(idRow);
  if (!id) throw new Error(`Could not find seeded base vacancy for patient ${patientId}`);
  return id;
}

/** Fetches all patient_addresses for a patient. */
export function getPatientAddresses(patientId: string): string[] {
  const out = runSQL(
    `SELECT id FROM patient_addresses WHERE patient_id = '${patientId}' ORDER BY created_at`,
  );
  const lines = out.split('\n').filter(l => l.trim());
  const sepIdx = lines.findIndex(l => l.startsWith('-'));
  if (sepIdx === -1) return [];
  return lines
    .slice(sepIdx + 1)
    .map(l => l.trim())
    .filter(l => l && !l.startsWith('('));
}

// ── Internal ─────────────────────────────────────────────────────────────────

/** Extracts the first UUID-shaped string from psql output. */
function extractUUID(psqlOutput: string): string | null {
  const match = psqlOutput.match(
    /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i,
  );
  return match ? match[0] : null;
}
