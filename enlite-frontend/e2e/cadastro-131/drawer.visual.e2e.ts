/**
 * Spec 131 T021 — visual rule for the ADMIN edit DRAWER (B04–B08), BEHAVIOR part (the screenshot enters in phase 4).
 * Each state is an independent `test()` with its own synthetic data ("W131 QA <state>", fixed ids) seeded by `runSQL`.
 * Real frontend + real API + real Postgres: no data mock. The only mock is the staff IDENTITY (`loginStaff131`); the Google
 * host is aborted (third-party block, nothing billed). Requests are COUNTED (`page.on('request')`), never intercepted.
 *
 * Phase 4 adds the pixel rule: `toHaveScreenshot` AFTER the behavior assertions of each state (mask budget measured first).
 *
 * Phase 0: B04–B08 are RED today, each by the defect of its row in `testes-visuais.md`:
 *   B04 BO-04 · B05 BO-09 · B06 BO-08 · B07 BO-06/F12 · B08 BO-16.
 * They go green when the fixes land. Soft assertions list every broken rule of a state in one run.
 */
import { test, expect, type Locator, type Page } from '@playwright/test';
import { runSQL } from '../helpers/patient-detail-a-helper';
import type { MockUser } from '../helpers/abac-stack-helper';
import { seedMockStaff, cleanupMockStaff } from '../helpers/vacancy-notes-e2e-helper';
import { ABAC_TENANT } from '../helpers/abac-stack-helper';
import { seed131, cleanup131, loginStaff131, masks131, expectMaskBudget131, type Seed131 } from './visual-131.helpers';

// Copy of the unit-test strings of T015 (the keys do not exist yet): literal on purpose.
const NO_POINT_WARNING = 'Sin ubicar, la prestadora queda bloqueada para postularse';
const SELECT_ADDRESS_ERROR = 'Seleccioná una dirección de la lista';
const ADDRESS_REQUIRED_ERROR = 'La dirección no puede quedar vacía';
const ADDRESS_LINE = 'Av. Corrientes 1234, CABA';

// Own staff + group ids (distinct from `ficha.visual.e2e.ts`): the two files never share a row.
const STAFF: MockUser = { uid: 'w131-staff-drawer', email: 'w131.staff.drawer@e2e.test', role: 'admin', country: 'AR' };
const STAFF_GROUP = '00000000-0000-4131-8000-0000000f0002';
const MASTER_GROUP = 'a0000000-0000-0000-0000-000000000001';

/** Staff `admin` in an AR-scoped group holding the cells of "Acesso Master": the API sheet answers only with a country scope. */
function seedStaff131(): void {
  cleanupStaff131();
  seedMockStaff(STAFF, 'W131 QA staff drawer');
  runSQL(`INSERT INTO iam.permission_groups (id, tenant_id, name, description) VALUES ('${STAFF_GROUP}', '${ABAC_TENANT}', 'W131 QA drawer', 'e2e spec 131')`);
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

/**
 * 1 synthetic provider REGISTERED and complete (personal data, 4 documents, phone, professional data, availability,
 * area WITH point). `unlocated` removes the point only after REGISTERED (the guard trigger refuses REGISTERED otherwise):
 * that leaves exactly 1 pending token, `worker_service_area_unlocated`.
 */
function seedDrawer(estado: string, suffix: number, opts: { unlocated?: boolean; experience?: string[] } = {}): Seed131 {
  purge131(idFor(suffix));
  const w = seed131(estado, suffix);
  const phone = `+54911${`0000${String(suffix).padStart(4, '0')}`}`;
  const experience = (opts.experience ?? ['adicciones']).map((e) => `'${e}'`).join(',');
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
  runSQL(`SELECT set_config('app.status_flow', 'TEST_FIXTURE', true); UPDATE workers SET status = 'REGISTERED' WHERE id = '${w.workerId}'`);
  if (opts.unlocated) runSQL(`UPDATE worker_service_areas SET latitude = NULL, longitude = NULL WHERE worker_id = '${w.workerId}'`);
  return w;
}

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

/** Soft + short timeout: each broken rule of a state is listed in one run without the sum of timeouts killing the test. */
const soft = expect.configure({ soft: true, timeout: 3_000 });

/** Counts requests by method + path (a counter, not a mock: the request still goes to the real API). */
function countRequests(page: Page, method: string, path: RegExp): { n: () => number } {
  let n = 0;
  page.on('request', (r) => {
    if (r.method() === method && path.test(r.url())) n++;
  });
  return { n: () => n };
}
const PROFILE_PATH = /\/api\/admin\/workers\/[^/?]+\/profile(\?|$)/;
const SERVICE_AREA_PATH = /\/api\/admin\/workers\/[^/?]+\/service-area(\?|$)/;

/** Staff login → the sheet of one provider → the edit drawer, opened by the real button. Google host aborted. */
async function openDrawer(page: Page, workerId: string): Promise<Locator> {
  await page.route(/maps\.googleapis\.com|maps\.google\.com/, (r) => r.abort());
  await loginStaff131(page, STAFF);
  await page.goto(`/admin/workers/${workerId}`);
  await expect(page.getByTestId('worker-contact-card')).toBeVisible({ timeout: 30_000 });
  await page.getByTestId('worker-edit-button').click();
  const drawer = page.getByTestId('worker-edit-modal');
  await expect(drawer).toBeVisible({ timeout: 15_000 });
  // The slide-in transition (300 ms) must end before any box is measured.
  await expect(drawer.getByTestId('we-save')).toBeVisible();
  await page.waitForTimeout(500);
  return drawer;
}

/** Human gesture on a text field: click, select all, type (never `fill`). */
async function retype(page: Page, field: Locator, text: string): Promise<void> {
  await field.click();
  await page.keyboard.press('ControlOrMeta+a');
  if (text) await page.keyboard.type(text);
  else await page.keyboard.press('Backspace');
}

/**
 * Mask of the sheet rows behind the drawer's backdrop: "Registrado en"/"Actualizado en" print the seed's NOW() (the day the suite
 * runs), not the state under test, and the card gives them no testid. The row (label + value) is masked; the drawer stays in the photo.
 */
const clockRows131 = (page: Page): Locator[] =>
  ['Registrado en:', 'Actualizado en:'].map((l) => page.getByTestId('worker-contact-card').getByText(l, { exact: true }).locator('..'));

const overlapArea = (a: { x: number; y: number; width: number; height: number }, b: { x: number; y: number; width: number; height: number }): number => {
  const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return w > 0 && h > 0 ? w * h : 0;
};

test.describe('drawer de edição do admin (B04–B08)', () => {
  test.setTimeout(120_000);
  // Real `users` row + AR-scoped group: only the login IDENTITY is mocked, authorization is the API's.
  test.beforeAll(() => seedStaff131());
  test.afterAll(() => cleanupStaff131());

  test('B04 — drawer · REGISTERED com pendência: confirmação de rebaixamento visível e 0 PATCH antes de confirmar', async ({ page }) => {
    const w = track(seedDrawer('b04 rebaixamento', 3004, { unlocated: true }));
    // Controle positivo da massa: REGISTERED com 1 pendência (a do endereço sem ponto), senão não há o que confirmar.
    expect(missingInDb(w.workerId)).toHaveLength(1);
    const patches = countRequests(page, 'PATCH', PROFILE_PATH);
    const drawer = await openDrawer(page, w.workerId);

    await retype(page, drawer.getByTestId('we-lastName'), 'Souza');
    await drawer.getByTestId('we-save').click();

    await soft(page.getByTestId('we-demote-confirm'), 'BO-04: confirmação de rebaixamento visível').toBeVisible();
    // Today the PATCH leaves right after the click (and the drawer closes): the 3 s above already covered that window.
    soft(patches.n(), 'BO-04: PATCH …/profile enviados antes de confirmar').toBe(0);
    await expectMaskBudget131(page, 'B04', clockRows131(page));
    await expect(page).toHaveScreenshot('b04.png', { animations: 'disabled', mask: masks131(page, clockRows131(page)) });
  });

  test('B05 — drawer · endereço sem sugestão: erro na área do cabeçalho sem rolar e aviso de bloqueio', async ({ page }) => {
    const w = track(seedDrawer('b05 sin sugerencia', 3005));
    expect(missingInDb(w.workerId)).toEqual([]);
    const drawer = await openDrawer(page, w.workerId);

    await retype(page, drawer.getByTestId('address-autocomplete-input'), 'Calle Inventada 123');
    await drawer.getByTestId('we-save').click();

    // Controle: o erro existe no DOM hoje (no fim do corpo) e depois do conserto (na faixa), então o vermelho é só a POSIÇÃO.
    const error = drawer.getByText(SELECT_ADDRESS_ERROR).first();
    await expect(error, 'controle: o erro do endereço está no DOM').toBeAttached({ timeout: 5_000 });

    const save = await drawer.getByTestId('we-save').boundingBox();
    const errorBox = await error.boundingBox();
    expect(save, 'controle: Guardar tem caixa').not.toBeNull();
    // "sem rolar" = o erro começa a menos de (fim do cabeçalho + 120 px); cabeçalho = botão Guardar + 20 px de padding (py-5).
    const budget = save!.y + save!.height + 20 + 120;
    soft(errorBox?.y ?? Number.POSITIVE_INFINITY, `BO-09: erro a ${errorBox?.y ?? 'n/a'} px do topo, limite ${budget} px`).toBeLessThan(budget);
    await soft(drawer.getByTestId('we-error-banner'), 'BO-09: faixa de erro sob o cabeçalho').toBeVisible();
    await soft(drawer.getByText(NO_POINT_WARNING).first(), 'BO-09: aviso de bloqueio').toBeVisible();
    await expectMaskBudget131(page, 'B05', clockRows131(page));
    await expect(page).toHaveScreenshot('b05.png', { animations: 'disabled', mask: masks131(page, clockRows131(page)) });
  });

  test('B06 — drawer · endereço apagado: drawer aberto, erro visível e 0 PUT …/service-area', async ({ page }) => {
    const w = track(seedDrawer('b06 endereco apagado', 3006));
    const puts = countRequests(page, 'PUT', SERVICE_AREA_PATH);
    const drawer = await openDrawer(page, w.workerId);

    const input = drawer.getByTestId('address-autocomplete-input');
    // Controle: o campo começa com o endereço gravado, senão "apagar" seria vácuo.
    await expect(input, 'controle: o endereço gravado aparece no campo').toHaveValue(ADDRESS_LINE, { timeout: 10_000 });
    await retype(page, input, '');
    await expect(input, 'controle: o campo foi esvaziado').toHaveValue('');
    await drawer.getByTestId('we-save').click();
    await page.waitForTimeout(1_500);

    await soft(page.getByTestId('worker-edit-modal'), 'BO-08: drawer segue aberto').toBeVisible();
    await soft(page.getByText(ADDRESS_REQUIRED_ERROR).first(), 'BO-08: erro "La dirección no puede quedar vacía"').toBeVisible();
    soft(puts.n(), 'BO-08: PUT …/service-area enviados').toBe(0);
    await expectMaskBudget131(page, 'B06', clockRows131(page));
    await expect(page).toHaveScreenshot('b06.png', { animations: 'disabled', mask: masks131(page, clockRows131(page)) });
    // O endereço gravado não muda (vale hoje e depois do conserto).
    expect(runSQL(`SELECT address_line FROM worker_service_areas WHERE worker_id = '${w.workerId}'`), 'o endereço no banco não mudou').toBe(ADDRESS_LINE);
  });

  test('B07 — drawer · tipos com 2 marcados: texto "reemplaza las demás" e os 2 nomes no gatilho', async ({ page }) => {
    const w = track(seedDrawer('b07 tipos marcados', 3007, { experience: ['adicciones', 'psicosis'] }));
    const drawer = await openDrawer(page, w.workerId);

    const trigger = drawer.locator('#we-experienceTypes');
    await expect(trigger, 'controle: o gatilho do campo existe').toBeVisible();
    await expect(drawer.locator('[role="listbox"]'), 'controle: nenhum combo aberto').toHaveCount(0);

    await soft(drawer.getByText(/reemplaza las demás/i), 'BO-06: texto de apoio da exclusividade').toBeVisible();
    const triggerText = (await trigger.innerText()).trim();
    soft(triggerText, 'F12: gatilho mostra os 2 nomes').toBe('Adicciones, Psicosis');
    soft(triggerText, 'F12: gatilho não conta').not.toMatch(/seleccionados/i);
    await expectMaskBudget131(page, 'B07', clockRows131(page));
    await expect(page).toHaveScreenshot('b07.png', { animations: 'disabled', mask: masks131(page, clockRows131(page)) });
  });

  test('B08 — drawer · raio aberto: sem opção "—" e o painel não cobre o campo "Dirección"', async ({ page }) => {
    const w = track(seedDrawer('b08 radio abierto', 3008));
    const drawer = await openDrawer(page, w.workerId);

    const trigger = drawer.getByTestId('we-radius');
    const address = drawer.getByTestId('address-autocomplete-input');
    await expect(trigger, 'controle: o gatilho do raio existe').toBeVisible();
    // A pessoa rola o corpo do drawer até o fim (o raio é o último campo) e abre a lista.
    await trigger.evaluate((el) => {
      let s: Element | null = el.parentElement;
      while (s && !(s.scrollHeight > s.clientHeight && /(auto|scroll)/.test(getComputedStyle(s).overflowY))) s = s.parentElement;
      if (s) s.scrollTop = s.scrollHeight;
    });
    await page.waitForTimeout(300);
    await trigger.click();
    const listbox = drawer.locator('[role="listbox"]');
    await expect(listbox, 'controle: a lista do raio abriu').toBeVisible({ timeout: 5_000 });

    const labels = (await listbox.locator('[role="option"]').allInnerTexts()).map((s) => s.trim());
    soft(labels, 'BO-16: opções do raio (só 5/10/20/50 km, sem "—")').toEqual(['5 km', '10 km', '20 km', '50 km']);
    const panel = await listbox.boundingBox();
    const field = await address.boundingBox();
    expect(panel && field, 'controle: painel e campo têm caixa').toBeTruthy();
    soft(overlapArea(panel!, field!), 'BO-16: área (px²) do painel sobre o campo "Dirección"').toBe(0);
    await expectMaskBudget131(page, 'B08', clockRows131(page));
    await expect(page).toHaveScreenshot('b08.png', { animations: 'disabled', mask: masks131(page, clockRows131(page)) });
  });
});
