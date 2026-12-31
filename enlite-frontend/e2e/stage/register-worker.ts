/** A new synthetic worker reaches REGISTERED through the screen (F3); the application chain needs one too. */
import { expect, type Page } from '@playwright/test';
import { escolherNoCombo, escolherPrimeiroNoCombo } from '../helpers/combobox';
import { uploadRequiredDocs } from '../helpers/worker-registration-ui-helper';
import { ADDRESS_QUERY } from './flows';
import { env, pickAddress, stamp, typeInto } from './support';

/** The account is a plus-tag of STAGE_WORKER_EMAIL: the test OTP is only honored for @enlite.test addresses. */
export async function registerWorker(page: Page): Promise<string> {
  const [local, domain] = env('STAGE_WORKER_EMAIL').split('@');
  if (domain !== 'enlite.test') throw new Error('STAGE_WORKER_EMAIL must end in @enlite.test (stage OTP guard).');
  // The sign-up policy wants upper, lower, digit and symbol; the account is throwaway.
  const password = `${env('STAGE_WORKER_PASSWORD')}Aa1!`;
  const code = env('E2E_OTP_CODE');
  const digits = String(Date.now()).slice(-8);
  const email = `${local}+${stamp()}@${domain}`;

  await page.addInitScript(() => localStorage.setItem('i18nextLng', 'es'));
  await page.goto('/register');
  await typeInto(page, page.locator('#email'), email);
  await typeInto(page, page.locator('#password'), password);
  await typeInto(page, page.locator('#confirmPassword'), password);
  await typeInto(page, page.locator('form input[type="tel"]'), `11${digits}`, /\d/);
  const consent = page.locator('form').getByRole('checkbox');
  // The input is sr-only; a person clicks the drawn box (top-left of the label, away from its links).
  await page.locator('form label', { has: page.getByRole('checkbox') }).click({ position: { x: 10, y: 10 } });
  await expect(consent).toBeChecked();
  const created = page.waitForResponse((r) => r.request().method() === 'POST' && /\/api\/workers\/init$/.test(r.url()));
  await page.locator('form button[type="submit"]').click();
  const workerId = ((await (await created).json()) as { data: { worker: { id: string } } }).data.worker.id;
  await expect(page).not.toHaveURL(/\/register/, { timeout: 60_000 });

  // Not fillGeneralInfo (helpers/worker-registration-ui-helper.ts) on purpose: that helper uses fill() and the
  // emulator's fixed OTP; the stage proof must type like a person, read each value back and use the stage OTP secret.
  await page.goto('/worker/profile?tab=general');
  await typeInto(page, page.locator('#fullName'), 'Prestador');
  await typeInto(page, page.locator('#lastName'), `Stage${stamp()} QA`);
  await page.getByTestId('phone-change-button').click();
  await typeInto(page, page.getByRole('dialog').locator('input[type="tel"]'), `11${digits}`, /\d/);
  await page.getByTestId('phone-verification-send').click();
  await typeInto(page, page.getByTestId('phone-verification-code'), code);
  await page.getByTestId('phone-verification-confirm').click();
  await expect(page.getByTestId('phone-verification-code')).toHaveCount(0);
  // Only the PUT that carries the last field counts: an earlier autosave (phone step) can answer after the typing.
  const general = page.waitForResponse((r) => r.url().includes('/api/workers/me/general-info') && r.request().method() === 'PUT'
    && ((r.request().postDataJSON() as { preferredAgeRange?: string[] }).preferredAgeRange?.length ?? 0) > 0);
  await typeInto(page, page.locator('#birthDate'), '01011990', '01/01/1990');
  await typeInto(page, page.locator('#cpf'), `20${digits}9`, /\d/);
  await escolherNoCombo(page, page.locator('#sex'), 'Masculino');
  await escolherNoCombo(page, page.locator('#gender'), 'Masculino');
  await escolherNoCombo(page, page.locator('#profession'), 'Acompañante Terapéutico');
  await escolherNoCombo(page, page.locator('#knowledgeLevel'), 'Terciario');
  await typeInto(page, page.locator('#professionalLicense'), 'Matricula QA');
  await escolherNoCombo(page, page.locator('#yearsExperience'), '0-2 años');
  for (const id of ['languages', 'experience-types', 'preferred-types', 'preferred-age-range']) {
    expect(await escolherPrimeiroNoCombo(page, `[data-testid="${id}"]`)).toBe(true);
  }
  // Autosave on blur.
  await page.locator('#fullName').click();
  await page.locator('#fullName').blur();
  expect((await general).ok()).toBe(true);

  await page.goto('/worker/profile?tab=address');
  const area = page.waitForResponse((r) => r.url().includes('/api/workers/me/service-area') && r.request().method() === 'PUT');
  await pickAddress(page, page.getByTestId('address-autocomplete-input'), ADDRESS_QUERY);
  expect((await area).ok()).toBe(true);

  await page.goto('/worker/profile?tab=availability');
  const availability = page.waitForResponse((r) => r.url().includes('/api/workers/me/availability') && r.request().method() === 'PUT');
  await page.getByTestId('day-schedule-add-monday').click();
  expect((await availability).ok()).toBe(true);

  // Real file inputs; asserts documents/save and the uploaded state of each slot.
  await uploadRequiredDocs(page, 'AT');
  console.log(`[stage-data] registered worker ${workerId} ${email}`);
  return workerId;
}

/**
 * An @enlite.test sign-up is born `is_test`, and the Kanban hides test workers on a real vacancy (the screen has no
 * way to make the patient a test one). The operator unchecks "Cuenta de prueba"; the stage holds no messaging credential.
 */
export async function unmarkTestAccount(admin: Page, workerId: string): Promise<void> {
  // By URL: the admin list and its search leave test workers out.
  await admin.goto(`/admin/workers/${workerId}`);
  const checkbox = admin.getByTestId('worker-test-account-checkbox');
  await expect(checkbox).toBeChecked();
  const saved = admin.waitForResponse((r) => r.request().method() === 'PATCH' && /\/test-flag$/.test(r.url()));
  await checkbox.click();
  expect((await saved).ok()).toBe(true);
  await expect(checkbox).not.toBeChecked();
}

/**
 * A prescreened worker stays in "Bloqueados" until staff validates the uploaded documents (spec 067). Call on the
 * worker profile, where `unmarkTestAccount` leaves the operator.
 */
export async function validateDocuments(admin: Page): Promise<void> {
  const pending = admin.locator('[data-testid^="validate-btn-"]');
  await expect(pending.first()).toBeVisible();
  for (let left = await pending.count(); left > 0; left -= 1) {
    await pending.first().click();
    await admin.getByTestId('confirm-validation-btn').click();
    await expect(pending).toHaveCount(left - 1);
  }
}
