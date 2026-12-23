/**
 * Spec 131 T022 — visual rule for the ADMIN lists (workers list, experience filter, vacancy Kanban, blocked attempts),
 * B10–B13. Phase 4 adds the pixel rule: `toHaveScreenshot` AFTER the behavior assertions of each state (mask budget measured
 * first). Each state is an independent `test()` with its own synthetic
 * data ("W131 QA <state>", fixed ids) seeded by `runSQL`. Real frontend + real API + real Postgres: no data mock. The only
 * mock is the staff IDENTITY (`loginStaff131`); the Google host is aborted (third-party block, nothing billed).
 *
 * Phase 0: B10–B13 are RED today, each by the defect of its row in `testes-visuais.md`:
 *   B10 BO-10/BO-16 · B11 BO-07 · B12 BO-03/BO-12 · B13 BO-14.
 * They go green when the fixes land. Soft assertions list every broken rule of a state in one run.
 *
 * Outbound (plan §6): B12 opens a Kanban whose cards have "Invitar"/"Reenviar" (real WhatsApp in prd). No test clicks them:
 * `page.route` registered BEFORE the Kanban opens aborts `**\/presentation-invite` and `**\/whatsapp/vacancy-match` and COUNTS
 * the attempts; the assertion is `n === 0` at the end and the count is printed.
 */
import { test, expect, type Locator, type Page } from '@playwright/test';
import { runSQL } from '../helpers/patient-detail-a-helper';
import type { MockUser } from '../helpers/abac-stack-helper';
import { seedMockStaff, cleanupMockStaff } from '../helpers/vacancy-notes-e2e-helper';
import { ABAC_TENANT } from '../helpers/abac-stack-helper';
import { seed131, cleanup131, loginStaff131, masks131, expectMaskBudget131, type Seed131 } from './visual-131.helpers';

// Copy of the unit-test strings of T016 / T200 (the keys do not exist yet): literal on purpose.
const UNLOCATED_LABEL = 'Dirección sin ubicar';
const BLOCKED_ACTION_REASON = 'Registro incompleto';
const NO_EXPERIENCE_LABEL = 'Sin experiencia previa';
const RAW_NO_EXPERIENCE = 'sin_experiencia';
const ADDRESS_LINE = 'Av. Corrientes 1234, CABA';

// Own staff + group ids (distinct from the other visual files): no file shares a row with another.
const STAFF: MockUser = { uid: 'w131-staff-listas', email: 'w131.staff.listas@e2e.test', role: 'admin', country: 'AR' };
const STAFF_GROUP = '00000000-0000-4131-8000-0000000f0003';
const MASTER_GROUP = 'a0000000-0000-0000-0000-000000000001';

/** Staff `admin` in an AR-scoped group holding the cells of "Acesso Master": the API answers only with a country scope. */
function seedStaff131(): void {
  cleanupStaff131();
  seedMockStaff(STAFF, 'W131 QA staff listas');
  runSQL(`INSERT INTO iam.permission_groups (id, tenant_id, name, description) VALUES ('${STAFF_GROUP}', '${ABAC_TENANT}', 'W131 QA listas', 'e2e spec 131')`);
  runSQL(`INSERT INTO iam.group_country_scopes (group_id, country, granted_by, reason) VALUES ('${STAFF_GROUP}', 'AR', '${STAFF.uid}', 'e2e setup')`);
  runSQL(`INSERT INTO iam.group_permissions (group_id, permission_id) SELECT '${STAFF_GROUP}', permission_id FROM iam.group_permissions WHERE group_id = '${MASTER_GROUP}'`);
  runSQL(`INSERT INTO iam.user_groups (user_id, group_id, tenant_id) VALUES ('${STAFF.uid}', '${STAFF_GROUP}', '${ABAC_TENANT}')`);
}
function cleanupStaff131(): void {
  runSQL(`DELETE FROM iam.permission_audit_log WHERE user_id = '${STAFF.uid}'`);
  runSQL(`DELETE FROM iam.permission_group_changes WHERE group_id = '${STAFF_GROUP}'`);
  runSQL(`DELETE FROM iam.user_groups WHERE group_id = '${STAFF_GROUP}'`);
  runSQL(`DELETE FROM iam.group_permissions WHERE group_id = '${STAFF_GROUP}'`);
  runSQL(`DELETE FROM iam.group_country_scopes WHERE group_id = '${STAFF_GROUP}'`);
  runSQL(`DELETE FROM iam.permission_groups WHERE id = '${STAFF_GROUP}'`);
  cleanupMockStaff(STAFF);
}

const idFor = (suffix: number): string => `00000000-0000-4131-8000-00000000${String(suffix).padStart(4, '0')}`;
const emailFor = (suffix: number): string => `w131.qa.${String(suffix).padStart(4, '0')}@test.local`;

function purgeWorker(workerId: string): void {
  runSQL(`DELETE FROM worker_blocked_applications WHERE worker_id = '${workerId}'`);
  runSQL(`DELETE FROM worker_job_applications WHERE worker_id = '${workerId}'`);
  runSQL(`DELETE FROM worker_service_areas WHERE worker_id = '${workerId}'`);
  runSQL(`DELETE FROM worker_availability WHERE worker_id = '${workerId}'`);
  cleanup131(workerId);
}

interface ProviderShape {
  /** `unlocated` removes the point only after REGISTERED (the guard trigger refuses REGISTERED otherwise). */
  area: 'ok' | 'unlocated';
  /** `validated` = every required document has its validation key (apto limiar); `pending` = documents_status 'pending'. */
  docs: 'validated' | 'pending';
  experience?: string[];
}

/**
 * 1 synthetic provider REGISTERED and complete (personal data, 4 documents, phone, professional data, availability, area).
 * Base = `seed131` (INCOMPLETE_REGISTER + 4 documents). With `unlocated` and `validated` documents the ONLY pending token in
 * `fn_worker_missing_fields(id, true)` is the area one (the card goes to Bloqueados for that single reason).
 */
function seedProvider(estado: string, suffix: number, shape: ProviderShape): Seed131 {
  purgeWorker(idFor(suffix));
  const w = seed131(estado, suffix);
  const phone = `+54911${`0000${String(suffix).padStart(4, '0')}`}`;
  const experience = (shape.experience ?? ['adicciones']).map((e) => `'${e}'`).join(',');
  runSQL(
    `UPDATE workers SET phone = '${phone}', knowledge_level = 'INTERMEDIATE', title_certificate = 'AT_CERT', ` +
      `experience_types = ARRAY[${experience}]::varchar[], preferred_types = ARRAY['DOMICILIARY']::varchar[], ` +
      `preferred_age_range = ARRAY['ADULT']::varchar[], phone_verified_normalized = normalize_phone_ar('${phone}'), ` +
      `phone_verified_at = NOW(), phone_verified_method = 'otp_whatsapp_template' WHERE id = '${w.workerId}'`,
  );
  runSQL(
    `INSERT INTO worker_service_areas (worker_id, country, address_line, latitude, longitude, radius_km, created_at, updated_at) ` +
      `VALUES ('${w.workerId}', 'AR', '${ADDRESS_LINE}', -34.6037, -58.3816, 20, NOW(), NOW())`,
  );
  runSQL(
    `INSERT INTO worker_availability (worker_id, day_of_week, start_time, end_time, timezone, created_at, updated_at) ` +
      `VALUES ('${w.workerId}', 1, '09:00', '17:00', 'America/Argentina/Buenos_Aires', NOW(), NOW())`,
  );
  // Documents in the owner's prefix (what the API signs); the validation keys are what "apto" reads (same as `insertAptoWorker`).
  const v = `{"validated_by": "qa@example.test", "validated_at": "2026-10-22T00:00:00Z"}`;
  const validations = shape.docs === 'validated' ? `'{"identity_document": ${v}, "criminal_record": ${v}, "resume_cv": ${v}, "at_certificate": ${v}}'::jsonb` : `'{}'::jsonb`;
  runSQL(
    `UPDATE worker_documents SET resume_cv_url = 'workers/${w.workerId}/resume_cv.pdf', identity_document_url = 'workers/${w.workerId}/identity_document.pdf', ` +
      `criminal_record_url = 'workers/${w.workerId}/criminal_record.pdf', at_certificate_url = 'workers/${w.workerId}/at_certificate.pdf', ` +
      `document_validations = ${validations}, documents_status = '${shape.docs === 'validated' ? 'approved' : 'pending'}' WHERE worker_id = '${w.workerId}'`,
  );
  runSQL(`SELECT set_config('app.status_flow', 'TEST_FIXTURE', true); UPDATE workers SET status = 'REGISTERED' WHERE id = '${w.workerId}'`);
  // Fixed registration instant (not NOW()): the list prints it in "Registro" and a clock-dependent text changes the width of its column.
  runSQL(`UPDATE workers SET created_at = '2026-01-15 12:00:00+00' WHERE id = '${w.workerId}'`);
  if (shape.area === 'unlocated') runSQL(`UPDATE worker_service_areas SET latitude = NULL, longitude = NULL WHERE worker_id = '${w.workerId}'`);
  return w;
}

const missingStrict = (workerId: string): string[] =>
  JSON.parse(runSQL(`SELECT fn_worker_missing_fields('${workerId}'::uuid, true)::text`)) as string[];
/** Registration limiar (what the list/sheet show): documents VALIDATION is not part of it, so `pending` documents do not add tokens. */
const missingRegistration = (workerId: string): string[] =>
  JSON.parse(runSQL(`SELECT fn_worker_missing_fields('${workerId}'::uuid)::text`)) as string[];

/** Synthetic patient + address + published (SEARCHING) vacancy, fixed ids. */
function seedVacancy(suffix: number): { patientId: string; vacancyId: string } {
  const patientId = idFor(suffix);
  const addressId = idFor(suffix + 1000);
  const vacancyId = idFor(suffix + 2000);
  purgeVacancy({ patientId, vacancyId });
  runSQL(
    `INSERT INTO patients (id, clickup_task_id, first_name, last_name, status, diagnosis, dependency_level, country, created_at, updated_at) ` +
      `VALUES ('${patientId}', 'W131-QA-${suffix}', 'W131', 'QA vaga ${suffix}', 'ACTIVE', 'TEA leve', 'SEVERE', 'AR', NOW(), NOW())`,
  );
  runSQL(
    `INSERT INTO patient_addresses (id, patient_id, address_formatted, address_raw, lat, lng, display_order, source, created_at, updated_at) ` +
      `VALUES ('${addressId}', '${patientId}', 'Av. Corrientes 1234, CABA, AR', '${ADDRESS_LINE}', -34.6037, -58.3816, 1, 'manual', NOW(), NOW())`,
  );
  runSQL(
    `INSERT INTO job_postings (id, vacancy_number, case_number, title, description, patient_id, patient_address_id, required_professions, ` +
      `providers_needed, status, is_draft, country, created_at, updated_at) VALUES ('${vacancyId}', nextval('job_postings_vacancy_number_seq'), ` +
      `${970_000 + suffix}, 'CASO ${970_000 + suffix}-base', '', '${patientId}', '${addressId}', ARRAY['AT']::varchar[], 1, 'SEARCHING', false, 'AR', NOW(), NOW())`,
  );
  return { patientId, vacancyId };
}

function purgeVacancy(v: { patientId: string; vacancyId: string }): void {
  runSQL(`DELETE FROM worker_blocked_applications WHERE job_posting_id = '${v.vacancyId}'`);
  runSQL(`DELETE FROM encuadres WHERE job_posting_id = '${v.vacancyId}'`);
  runSQL(`DELETE FROM worker_job_applications WHERE job_posting_id = '${v.vacancyId}'`);
  runSQL(`DELETE FROM job_postings WHERE id = '${v.vacancyId}'`);
  runSQL(`DELETE FROM patient_addresses WHERE patient_id = '${v.patientId}'`);
  runSQL(`DELETE FROM patients WHERE id = '${v.patientId}'`);
}

const workers: string[] = [];
const vacancies: Array<{ patientId: string; vacancyId: string }> = [];
test.afterEach(() => {
  while (vacancies.length) purgeVacancy(vacancies.pop() as { patientId: string; vacancyId: string });
  while (workers.length) purgeWorker(workers.pop() as string);
});
const trackWorker = (w: Seed131): Seed131 => {
  workers.push(w.workerId);
  return w;
};
const trackVacancy = (v: { patientId: string; vacancyId: string }): { patientId: string; vacancyId: string } => {
  vacancies.push(v);
  return v;
};

/** Soft + short timeout: each broken rule of a state is listed in one run without the sum of timeouts killing the test. */
const soft = expect.configure({ soft: true, timeout: 3_000 });

/** Staff login with the Google host aborted (nothing billed, no third-party noise). */
async function login(page: Page): Promise<void> {
  await page.route(/maps\.googleapis\.com|maps\.google\.com/, (r) => r.abort());
  await loginStaff131(page, STAFF);
}

/**
 * Mask of the workers list (B10, B11): the 3 counters ("Registros Hoy/Ayer/hace 7 días") count rows by the day of the run and
 * flip between buckets with the hour. Only the number block is masked (label and card stay in the photo).
 */
const listClock131 = (page: Page): Locator[] => [
  page.locator('[data-testid^="worker-stats-"] > div.flex-col'),
];

/** The providers list, narrowed to ONE synthetic provider by e-mail (a plain-text column: `ILIKE`), human typing. */
async function openWorkersList(page: Page, email: string): Promise<Locator> {
  await login(page);
  await page.goto('/admin/workers');
  const search = page.getByPlaceholder('Nombre, email o teléfono');
  await expect(search).toBeVisible({ timeout: 30_000 });
  await search.click();
  await page.keyboard.type(email);
  const row = page.getByRole('row').filter({ hasText: email });
  await expect(row, 'controle: a prestadora semeada está na lista').toBeVisible({ timeout: 20_000 });
  return row;
}

test.describe('listas, filtro, Kanban e tentativas do admin (B10–B13)', () => {
  test.setTimeout(120_000);
  // Real `users` row + AR-scoped group: only the login IDENTITY is mocked, authorization is the API's.
  test.beforeAll(() => seedStaff131());
  test.afterAll(() => cleanupStaff131());

  test('B10 — lista /admin/workers · REGISTERED barrada: "Registro" com a pendência, "Documentación" não verde e bandeira carrega sem rede externa', async ({ page, context }) => {
    // Documentos pendentes + REGISTERED sem ponto: hoje `documentsComplete = (status === 'REGISTERED')` pinta "Completos" verde.
    const w = trackWorker(seedProvider('b10 lista', 4010, { area: 'unlocated', docs: 'pending' }));
    expect(missingRegistration(w.workerId), 'controle da massa: 1 pendência de cadastro (a do endereço sem ponto)').toHaveLength(1);
    expect(runSQL(`SELECT documents_status FROM worker_documents WHERE worker_id = '${w.workerId}'`), 'controle: documento pendente no banco').toBe('pending');
    // Host da bandeira (terceiro) bloqueado ANTES de abrir a tela: a bandeira tem que vir de arquivo local.
    await context.route(/(^|\.)c\.animaapp\.com/, (r) => r.abort());

    const row = await openWorkersList(page, w.email);

    // "Registro": a pendência da prestadora está na linha (hoje a lista não traz `missingFields`).
    await soft(row.getByText(UNLOCATED_LABEL), 'BO-10: coluna "Registro" mostra a pendência da prestadora').toBeVisible();

    // "Documentación": o status do DOCUMENTO, não o status do cadastro. A coluna é achada pelo cabeçalho (a posição muda com a coluna nova).
    const headers = await page.getByRole('columnheader').allInnerTexts();
    const docsIdx = headers.findIndex((h) => /Documentaci/i.test(h));
    expect(docsIdx, 'controle: o cabeçalho "Documentación" existe').toBeGreaterThanOrEqual(0);
    const docsCell = row.getByRole('cell').nth(docsIdx);
    await soft(docsCell.locator('.bg-green-100'), 'BO-10: "Documentación" não está verde com documento pendente').toHaveCount(0);
    await soft(docsCell, 'BO-10: "Documentación" não diz "Completos" com documento pendente').not.toContainText(/Completos/i);

    // BO-16: a bandeira do cabeçalho (irmã do texto do país) tem largura natural > 0 com o host externo bloqueado.
    const flag = page.locator('h1', { hasText: /^Prestadores$/ }).locator('xpath=following-sibling::div//img').first();
    await expect(flag, 'controle: a bandeira está no DOM').toBeAttached({ timeout: 10_000 });
    await page.waitForLoadState('networkidle');
    const naturalWidth = await flag.evaluate((img: HTMLImageElement) => img.naturalWidth);
    soft(naturalWidth, 'BO-16: bandeira (naturalWidth) com o host externo bloqueado').toBeGreaterThan(0);
    // The photo must hold the row under test ("Registro" + "Documentación"), which starts below the fold at 1440x900.
    await row.scrollIntoViewIfNeeded();
    await expectMaskBudget131(page, 'B10', listClock131(page));
    await expect(page).toHaveScreenshot('b10.png', { animations: 'disabled', mask: masks131(page, listClock131(page)) });
  });

  test('B11 — lista · filtro "Tipo experiencia" aberto: rótulo traduzido, sem "sin_experiencia" cru', async ({ page }) => {
    const w = trackWorker(seedProvider('b11 filtro', 4011, { area: 'ok', docs: 'validated', experience: [RAW_NO_EXPERIENCE] }));
    await openWorkersList(page, w.email);

    // O filtro vem de DISTINCT unnest(experience_types) do banco: a massa acima garante a opção "sin_experiencia".
    const filters = page.getByTestId('worker-profile-filters');
    const trigger = filters.getByText('Tipo experiencia', { exact: true }).locator('xpath=following::*[@role="combobox"][1]');
    await trigger.click();
    const options = page.getByRole('option');
    await expect(options.first(), 'controle: o painel de opções abriu').toBeVisible({ timeout: 10_000 });
    await expect(page.locator(`[role="option"][data-value="${RAW_NO_EXPERIENCE}"]`), 'controle: a opção do valor da massa existe').toBeAttached();

    const labels = (await options.allInnerTexts()).map((s) => s.trim());
    soft(labels, 'BO-07: nenhuma opção com o valor cru "sin_experiencia"').not.toContain(RAW_NO_EXPERIENCE);
    soft(labels, 'BO-07: a opção "Sin experiencia previa" existe').toContain(NO_EXPERIENCE_LABEL);
    await expectMaskBudget131(page, 'B11', listClock131(page));
    await expect(page).toHaveScreenshot('b11.png', { animations: 'disabled', mask: masks131(page, listClock131(page)) });
  });

  test('B12 — Kanban · card em Bloqueados: tag "Dirección sin ubicar", Invitar/Reenviar desabilitados e 0 requisições de envio', async ({ page }) => {
    const w = trackWorker(seedProvider('b12 bloqueada', 4012, { area: 'unlocated', docs: 'validated' }));
    const { vacancyId } = trackVacancy(seedVacancy(5012));
    runSQL(
      `INSERT INTO worker_job_applications (worker_id, job_posting_id, application_funnel_stage, source) ` +
        `VALUES ('${w.workerId}', '${vacancyId}', 'COMPLETED', 'talentum')`,
    );
    // Controles da massa: não apta e com UMA pendência (a do endereço sem ponto) — é por ela que o card vai a Bloqueados.
    expect(runSQL(`SELECT fn_worker_is_apto('${w.workerId}'::uuid)::text`), 'controle: a prestadora não é apta').toBe('false');
    expect(missingStrict(w.workerId), 'controle da massa: 1 pendência').toHaveLength(1);

    // Canal de envio bloqueado ANTES de abrir o Kanban: nenhum teste clica nos botões; se algo sair, a rota aborta e conta.
    let sent = 0;
    await page.route('**/presentation-invite', (r) => { sent++; void r.abort(); });
    await page.route('**/whatsapp/vacancy-match', (r) => { sent++; void r.abort(); });

    await login(page);
    await page.addInitScript((key) => window.localStorage.setItem(key, 'kanban'), `vacancy-funnel-view-v2-${vacancyId}`);
    await page.goto(`/admin/vacancies/${vacancyId}`);
    await page.waitForSelector('[data-testid="kanban-board"]', { state: 'attached', timeout: 30_000 });
    await expect(page.getByTestId('kanban-column-BLOQUEADO-count'), 'controle: 1 card na coluna Bloqueados').toHaveText('1', { timeout: 20_000 });
    const card = page.locator('[data-testid="kanban-column-BLOQUEADO"] [data-testid^="kanban-card-"][data-stage]').first();
    await expect(card, 'controle: o card está na coluna Bloqueados').toBeAttached();
    await card.scrollIntoViewIfNeeded();

    // BO-03: a tag do card diz que o endereço existe e não tem ponto (hoje: "Área de atención", igual a quem não tem área).
    await soft(card.getByTestId('blocked-missing-fields'), 'BO-03: tag "Dirección sin ubicar" no card').toContainText(UNLOCATED_LABEL);

    // BO-12: Invitar e Reenviar desabilitados, com o motivo (hoje: habilitados — um clique manda WhatsApp real).
    await soft(card.getByTestId('presentation-invite-button'), 'BO-12: "Invitar" desabilitado').toBeDisabled();
    await soft(card.getByTestId('resend-button'), 'BO-12: "Reenviar" desabilitado').toBeDisabled();
    await soft(card.getByTestId('presentation-invite-section'), 'BO-12: motivo junto de "Invitar"').toContainText(BLOCKED_ACTION_REASON);
    await soft(card.getByTestId('resend-section'), 'BO-12: motivo junto de "Reenviar"').toContainText(BLOCKED_ACTION_REASON);

    // 0 requisições de envio (impresso): ninguém clicou, e a rota abortaria se alguém clicasse.
    console.log(`[B12] requisicoes de envio = ${sent}`);
    expect(sent, 'nenhuma requisição de envio (presentation-invite / whatsapp/vacancy-match)').toBe(0);
    await expectMaskBudget131(page, 'B12');
    await expect(page).toHaveScreenshot('b12.png', { animations: 'disabled', mask: masks131(page) });
    // Same count again AFTER the photo: the screenshot path clicks nothing either.
    expect(sent, 'nenhuma requisição de envio depois do screenshot').toBe(0);
  });

  test('B13 — postulaciones bloqueadas · tentativa órfã: sem link para /admin/workers/… na linha órfã, link mantido na válida', async ({ page }) => {
    const valid = trackWorker(seedProvider('b13 valida', 4013, { area: 'unlocated', docs: 'validated' }));
    const { vacancyId } = trackVacancy(seedVacancy(5013));
    const orphanId = idFor(4113); // nenhum worker com este id: a tentativa não tem FK (209_worker_blocked_applications.sql)
    runSQL(`DELETE FROM workers WHERE id = '${orphanId}'`);
    expect(runSQL(`SELECT count(*) FROM workers WHERE id = '${orphanId}'`), 'controle: a prestadora órfã não existe').toBe('0');
    runSQL(
      `INSERT INTO worker_blocked_applications (worker_id, job_posting_id, blocked_reason, blocked_reason_at_attempt, missing_fields, attempt_count, last_attempted_at) ` +
        // Fixed instants (not NOW()): "Último intento" prints them, and a clock-dependent text changes the width of its column
        // and shifts the neighbors by 1px (measured 3 of 5 repeats). Distinct instants also fix the row order (orphan first).
        `VALUES ('${orphanId}', '${vacancyId}', 'worker_not_found', 'worker_not_found', '[]'::jsonb, 1, '2026-12-01 10:00:00+00'), ` +
        `('${valid.workerId}', '${vacancyId}', 'registration_incomplete', 'registration_incomplete', '["worker_service_areas"]'::jsonb, 1, '2026-12-01 09:00:00+00')`,
    );

    await login(page);
    await page.goto('/admin/recruitment/blocked-attempts');
    await expect(page.getByTestId('blocked-content')).toBeVisible({ timeout: 30_000 });
    // Filtra pela vaga da massa: a lista de verdade tem milhares de tentativas. COLA o id inteiro (1 evento): digitar tecla a tecla
    // manda um UUID parcial à API ("Invalid uuid") e a tela troca os filtros pelo estado de erro.
    const vacancyFilter = page.getByTestId('blocked-filters').locator('input').first();
    await vacancyFilter.click();
    await page.keyboard.insertText(vacancyId);

    const orphanRow = page.getByRole('row').filter({ hasText: orphanId.slice(0, 8) });
    const validRow = page.getByRole('row').filter({ hasText: 'W131' });
    await expect(orphanRow, 'controle: a linha órfã está na tela').toBeVisible({ timeout: 20_000 });
    await expect(validRow, 'controle: a linha da prestadora válida está na tela').toBeVisible();

    // Hoje a linha órfã linka para uma prestadora que não existe (404).
    await soft(orphanRow.locator('a[href^="/admin/workers/"]'), 'BO-14: linha órfã sem link para /admin/workers/…').toHaveCount(0);
    // Negativo: a prestadora válida mantém o link.
    await soft(validRow.locator(`a[href="/admin/workers/${valid.workerId}"]`), 'BO-14: prestadora válida mantém o link').toHaveCount(1);
    await expectMaskBudget131(page, 'B13');
    await expect(page).toHaveScreenshot('b13.png', { animations: 'disabled', mask: masks131(page) });
  });
});
