/** Spec 142 CA-2 (RF-2): create, edit and export a therapeutic project, with the stage catalogs. */
import { expect, test, type Page } from '@playwright/test';
import { escolherNoCombo } from '../helpers/combobox';
import { createCase } from './flows';
import { dragAssistantsFabAway, loginAdmin, typeInto } from './support';

async function checkFirst(page: Page, prefix: string): Promise<void> {
  const box = page.locator(`[data-testid^="${prefix}"]`).first();
  await page.locator('label', { has: box }).first().click();
  await expect(box).toBeChecked();
}

async function save(page: Page): Promise<{ id: string; version: string }> {
  const created = page.waitForResponse((r) => r.request().method() === 'POST' && /\/therapeutic-projects$/.test(r.url()));
  await page.getByTestId('tp-save').click();
  const response = await created;
  expect(response.ok()).toBe(true);
  return ((await response.json()) as { data: { id: string; version: string } }).data;
}

test('F2: therapeutic project created, edited and exported as PDF @regression', async ({ page }) => {
  await loginAdmin(page);
  const { patientId } = await createCase(page);
  await page.goto(`/admin/patients/${patientId}`);
  await page.getByTestId('tp-new-btn').click();
  await escolherNoCombo(page, page.getByTestId('tp-modality'), 'Híbrida');
  await page.getByTestId('tp-icd-input').click();
  await page.keyboard.type('esquizofrenia');
  await page.getByTestId('tp-icd-option-0').click();
  await expect(page.getByTestId('tp-diagnosis-chip')).toHaveCount(1);
  await typeInto(page, page.locator('#tp-clinicalContext'), 'Sintesis clinica sintetica QA');
  await typeInto(page, page.locator('#tp-generalObjective'), 'Objetivo general sintetico QA');
  await checkFirst(page, 'tp-obj-');
  await checkFirst(page, 'tp-act-');
  // Native date inputs take month, day, year from the keyboard (Chromium en-US).
  await page.locator('#tp-startDate').click();
  await page.keyboard.type('09012027');
  await page.locator('#tp-endDate').click();
  await page.keyboard.type('12312027');
  await expect(page.locator('#tp-endDate')).toHaveValue('2027-12-31');
  await dragAssistantsFabAway(page);
  const first = await save(page);
  expect(first.version).toBe('V.1.0');

  // After a save the drawer stays open in view mode: edit from its own header.
  const drawer = page.getByTestId('therapeutic-project-drawer');
  await drawer.getByRole('button', { name: 'Editar' }).click();
  await escolherNoCombo(page, page.getByTestId('tp-modality'), 'On-line');
  expect((await save(page)).version).toBe('V.1.1');

  await drawer.getByRole('button', { name: 'Cerrar' }).click();
  await expect(drawer).toHaveCount(0);
  await page.getByTestId(`tp-view-${first.id}`).click();
  const download = page.waitForEvent('download');
  await page.getByTestId('therapeutic-project-export-btn').click();
  expect((await download).suggestedFilename()).toMatch(/^proyecto-terapeutico-.*\.pdf$/);
  await expect(page.getByTestId('therapeutic-project-export-error')).toHaveCount(0);
});
