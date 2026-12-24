/**
 * Spec 131 T020 — visual rule for the ADMIN worker sheet (B01, B02, B03, B09), BEHAVIOR + PIXEL part
 * (`toHaveScreenshot` after the behavior assertions; amd64 `*-linux.png` baselines, T405). Each state is an independent `test()` with its own synthetic data ("W131 QA <state>",
 * fixed ids) seeded by `runSQL`. Real frontend + real API + real Postgres: no data mock. The only mock is the staff IDENTITY
 * (`loginStaff131`); the Google host is aborted (third-party block, nothing billed). No test clicks anything that sends a message.
 *
 * Phase 0: B01, B02, B03 and B09 are RED today, each by the defect of its row in `testes-visuais.md`:
 *   B01 BO-01/02/03/13 · B02 BO-02/11 · B03 BO-13 (BO-01 negative control kept) · B09 BO-15.
 * They go green when the fixes land. Soft assertions list every broken rule of a state in one run.
 */
import { test, expect, type Page } from '@playwright/test';
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { runSQL } from '../helpers/patient-detail-a-helper';
import type { MockUser } from '../helpers/abac-stack-helper';
import { seedMockStaff, cleanupMockStaff } from '../helpers/vacancy-notes-e2e-helper';
import { ABAC_TENANT } from '../helpers/abac-stack-helper';
import { seed131, cleanup131, loginStaff131, masks131, expectMaskBudget131, type Seed131 } from './visual-131.helpers';

const ES = JSON.parse(
  readFileSync(fileURLToPath(new URL('../../src/infrastructure/i18n/locales/es.json', import.meta.url)), 'utf8'),
) as { admin: { blockedAttempts: { missingField: Record<string, string> } } };
const MISSING_LABELS = ES.admin.blockedAttempts.missingField;

// New copy of T200 (keys do not exist yet): literal on purpose, the same strings as the unit tests.
const COMPLETE = 'Registro completo';
const PENDING = 'Registro con pendientes';
const UNLOCATED_LABEL = 'Dirección sin ubicar';

const STAFF: MockUser = { uid: 'w131-staff-ficha', email: 'w131.staff.ficha@e2e.test', role: 'admin', country: 'AR' };

const STAFF_GROUP = '00000000-0000-4131-8000-0000000f0001';
const MASTER_GROUP = 'a0000000-0000-0000-0000-000000000001';

/** Staff `admin` in an AR-scoped group holding the cells of "Acesso Master": the API sheet answers only with a country scope. */
function seedStaff131(): void {
  cleanupStaff131();
  seedMockStaff(STAFF, 'W131 QA staff');
  runSQL(`INSERT INTO iam.permission_groups (id, tenant_id, name, description) VALUES ('${STAFF_GROUP}', '${ABAC_TENANT}', 'W131 QA ficha', 'e2e spec 131')`);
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

function purge131(workerId: string): void {
  runSQL(`DELETE FROM worker_service_areas WHERE worker_id = '${workerId}'`);
  runSQL(`DELETE FROM worker_availability WHERE worker_id = '${workerId}'`);
  cleanup131(workerId);
}

interface Shape131 {
  status: 'REGISTERED' | 'INCOMPLETE_REGISTER';
  area: 'ok' | 'unlocated' | 'none';
  /** columns left WITHOUT value (each becomes 1 token in `fn_worker_missing_fields`). */
  omit?: Array<'knowledge_level' | 'title_certificate'>;
  docs?: 'all' | 'none';
  availability?: boolean;
  profession?: string;
}

/** 1 synthetic provider, complete except what `shape` removes. Base = `seed131` (personal data + 4 documents). */
function seedFicha(estado: string, suffix: number, shape: Shape131): Seed131 {
  const { status, area, omit = [], docs = 'all', availability = true, profession = 'AT' } = shape;
  purge131(idFor(suffix));
  const w = seed131(estado, suffix);
  const n = String(suffix).padStart(4, '0');
  const phone = `+54911${`0000${n}`}`;
  runSQL(
    `UPDATE workers SET profession = '${profession}', phone = '${phone}', ` +
      `knowledge_level = ${omit.includes('knowledge_level') ? 'NULL' : `'INTERMEDIATE'`}, ` +
      `title_certificate = ${omit.includes('title_certificate') ? 'NULL' : `'AT_CERT'`}, ` +
      `experience_types = ARRAY['TEA','MOTORA']::varchar[], preferred_types = ARRAY['DOMICILIARY']::varchar[], ` +
      `preferred_age_range = ARRAY['ADULT']::varchar[], phone_verified_normalized = normalize_phone_ar('${phone}'), ` +
      `phone_verified_at = NOW(), phone_verified_method = 'otp_whatsapp_template' WHERE id = '${w.workerId}'`,
  );
  // The area is born WITH a point; "unlocated" removes it only after REGISTERED (the guard trigger refuses REGISTERED otherwise).
  if (area !== 'none') {
    runSQL(
      `INSERT INTO worker_service_areas (worker_id, country, address_line, latitude, longitude, radius_km, created_at, updated_at) ` +
        `VALUES ('${w.workerId}', 'AR', 'Av. Corrientes 1234, CABA', -34.6037, -58.3816, 20, NOW(), NOW())`,
    );
  }
  if (availability) {
    runSQL(
      `INSERT INTO worker_availability (worker_id, day_of_week, start_time, end_time, timezone, created_at, updated_at) ` +
        `VALUES ('${w.workerId}', 1, '09:00', '17:00', 'America/Argentina/Buenos_Aires', NOW(), NOW())`,
    );
  }
  if (docs === 'none') runSQL(`DELETE FROM worker_documents WHERE worker_id = '${w.workerId}'`);
  // `app.status_flow` in the SAME implicit transaction (same convention as `eligibility-worker-helper`): flow TEST_FIXTURE.
  if (status === 'REGISTERED') {
    runSQL(`SELECT set_config('app.status_flow', 'TEST_FIXTURE', true); UPDATE workers SET status = 'REGISTERED' WHERE id = '${w.workerId}'`);
  }
  if (area === 'unlocated') {
    runSQL(`UPDATE worker_service_areas SET latitude = NULL, longitude = NULL WHERE worker_id = '${w.workerId}'`);
  }
  return w;
}

/** The database SSOT for the provider: the list the sheet must show. */
const missingInDb = (workerId: string): string[] =>
  JSON.parse(runSQL(`SELECT fn_worker_missing_fields('${workerId}'::uuid)::text`)) as string[];

const created: string[] = [];
test.afterEach(() => {
  while (created.length) purge131(created.pop() as string);
});
const track = (w: Seed131): Seed131 => {
  created.push(w.workerId);
  return w;
};

/** Staff login + the sheet of one provider. Google host aborted (third-party block): the real widget never loads. */
async function openSheet(page: Page, workerId: string): Promise<void> {
  await page.route(/maps\.googleapis\.com|maps\.google\.com/, (r) => r.abort());
  await loginStaff131(page, STAFF);
  await page.goto(`/admin/workers/${workerId}`);
  await expect(page.getByTestId('worker-contact-card')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('worker-professional-card')).toBeVisible();
}

/** Soft + short timeout: each broken rule of a state is listed in one run without the sum of timeouts killing the test. */
const soft = expect.configure({ soft: true, timeout: 3_000 });

/**
 * Mask of the sheet's clock-dependent rows: "Registrado en"/"Actualizado en" print the seed's NOW() (the day the suite runs), not
 * the state under test, and the card gives them no testid. The row (label + value) is masked, the rest of the card stays in the photo.
 */
const clockRows131 = (page: Page) =>
  ['Registrado en:', 'Actualizado en:'].map((l) =>
    page.getByTestId('worker-contact-card').getByText(l, { exact: true }).locator('..'),
  );

const badgeClass = (card: ReturnType<Page['getByTestId']>, text: string) =>
  card.getByText(text, { exact: true }).locator('xpath=ancestor-or-self::*[contains(@class,"bg-")][1]').getAttribute('class', { timeout: 3_000 });

test.describe('ficha do admin (B01–B03, B09)', () => {
  test.setTimeout(120_000);
  // Real `users` row + AR-scoped group: only the login IDENTITY is mocked, authorization is the API's.
  test.beforeAll(() => seedStaff131());
  test.afterAll(() => cleanupStaff131());

  test('B01 — ficha · REGISTERED sem ponto: sem "Registro completo", selo âmbar, "Dirección sin ubicar", rótulos 1×', async ({ page }) => {
    const w = track(seedFicha('b01 registered sem ponto', 2001, { status: 'REGISTERED', area: 'unlocated' }));
    // Massa correta: o cadastro só está barrado pelo endereço sem ponto (1 token), o resto está completo.
    expect(missingInDb(w.workerId)).toHaveLength(1);
    await openSheet(page, w.workerId);
    const contact = page.getByTestId('worker-contact-card');
    const address = page.getByTestId('worker-address-card');

    await soft(contact.getByText(COMPLETE, { exact: true }), 'BO-01: sem selo verde').toHaveCount(0);
    await soft(contact.getByText(PENDING, { exact: true }), 'BO-01: selo "Registro con pendientes"').toBeVisible();
    const cls = (await badgeClass(contact, PENDING).catch(() => '')) ?? '';
    soft(cls, 'BO-01: selo âmbar').toMatch(/amber|yellow|wait/);
    soft(cls, 'BO-01: selo não é verde').not.toMatch(/turquoise|green/);
    await soft(contact.getByText(UNLOCATED_LABEL, { exact: true }), 'BO-02/BO-03: motivo "Dirección sin ubicar" na ficha').toBeVisible();
    await soft(address.getByText('Dirección:', { exact: true }), 'BO-13: "Dirección:" 1×').toHaveCount(1);
    await expectMaskBudget131(page, 'B01', clockRows131(page));
    await expect(page).toHaveScreenshot('b01.png', { animations: 'disabled', mask: masks131(page, clockRows131(page)) });
  });

  test('B02 — ficha · incompleta: pendências = fn_worker_missing_fields; profissão "Cuidador/a", não CAREGIVER', async ({ page }) => {
    const w = track(
      seedFicha('b02 incompleta', 2002, {
        status: 'INCOMPLETE_REGISTER',
        area: 'none',
        omit: ['knowledge_level', 'title_certificate'],
        docs: 'none',
        availability: false,
        profession: 'CAREGIVER',
      }),
    );
    const tokens = missingInDb(w.workerId);
    // Controle positivo da medição: a massa tem várias pendências, senão "lista igual" seria vácuo.
    expect(tokens.length).toBeGreaterThanOrEqual(4);
    await openSheet(page, w.workerId);
    const contact = page.getByTestId('worker-contact-card');

    for (const token of tokens) {
      const label = MISSING_LABELS[token] ?? token;
      await soft(contact.getByText(label, { exact: true }), `BO-02: pendência "${token}" listada como "${label}"`).toHaveCount(1);
    }
    const prof = page.getByTestId('worker-professional-card');
    await soft(prof, 'BO-11: sem enum cru').not.toContainText('CAREGIVER');
    await soft(prof.getByText('Cuidador/a', { exact: true }), 'BO-11: rótulo "Cuidador/a"').toBeVisible();

    await expectMaskBudget131(page, 'B02', clockRows131(page));
    await expect(page).toHaveScreenshot('b02.png', { animations: 'disabled', mask: masks131(page, clockRows131(page)) });
  });

  test('B03 — ficha · completa: selo verde na linha "Estado"; "Dirección" e "Radio" 1× (controle negativo de BO-01)', async ({ page }) => {
    const w = track(seedFicha('b03 completa', 2003, { status: 'REGISTERED', area: 'ok' }));
    expect(missingInDb(w.workerId)).toEqual([]);
    await openSheet(page, w.workerId);
    const contact = page.getByTestId('worker-contact-card');
    const address = page.getByTestId('worker-address-card');

    // Controle negativo de BO-01: completa mantém o selo verde (passa hoje e depois do conserto).
    await expect(contact.getByText(COMPLETE, { exact: true })).toBeVisible();
    const cls = (await badgeClass(contact, COMPLETE)) ?? '';
    expect(cls).toMatch(/turquoise|green/);

    // BO-13: o selo mora na linha "Estado", sem "Estado: —".
    const row = contact.getByText('Estado:', { exact: true }).locator('..');
    await soft(row, 'BO-13: selo na linha "Estado"').toContainText(COMPLETE);
    await soft(row, 'BO-13: sem "Estado: —"').not.toContainText('—');
    await soft(address.getByText('Dirección:', { exact: true }), 'BO-13: "Dirección:" 1×').toHaveCount(1);
    await soft(address.getByText('Radio de atención:', { exact: true }), 'BO-13: "Radio de atención:" 1×').toHaveCount(1);

    await expectMaskBudget131(page, 'B03', clockRows131(page));
    await expect(page).toHaveScreenshot('b03.png', { animations: 'disabled', mask: masks131(page, clockRows131(page)) });
  });

  test('B09 — ficha · após salvar o sobrenome: h1 com o nome novo sem recarregar', async ({ page }) => {
    const w = track(seedFicha('b09 titulo', 2009, { status: 'REGISTERED', area: 'ok' }));
    await openSheet(page, w.workerId);
    const title = page.getByRole('heading', { level: 1 });
    await expect(title).toContainText('QA b09 titulo');

    await page.getByTestId('worker-edit-button').click();
    const drawer = page.getByTestId('worker-edit-modal');
    await expect(drawer).toBeVisible({ timeout: 15_000 });
    const last = drawer.getByTestId('we-lastName');
    await last.click();
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.type('Souza');
    const patched = page.waitForResponse(
      (r) => r.url().includes(`/api/admin/workers/${w.workerId}/profile`) && r.request().method() === 'PATCH' && r.ok(),
    );
    await drawer.getByTestId('we-save').click();
    await patched;

    await soft(title, 'BO-15: título com o sobrenome novo sem recarregar').toContainText('W131 Souza', { timeout: 10_000 });

    await expectMaskBudget131(page, 'B09', clockRows131(page));
    await expect(page).toHaveScreenshot('b09.png', { animations: 'disabled', mask: masks131(page, clockRows131(page)) });
    // Controle positivo: o salvar valeu (recarregando, o nome novo aparece), então o vermelho acima é só o título velho.
    await page.reload();
    await expect(page.getByRole('heading', { level: 1 })).toContainText('W131 Souza', { timeout: 30_000 });
  });
});
