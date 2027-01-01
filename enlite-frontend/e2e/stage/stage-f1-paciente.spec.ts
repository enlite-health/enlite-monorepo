/** Spec 142 CA-1 (RF-1): the operator registers a patient and books the admission; the calendar is the stage fake. */
import { expect, test } from '@playwright/test';
import { digitarDataNoCampo } from '../helpers/itinerario-aba-e2e-helper';
import { createPatient, openPatientTab } from './flows';
import { futureWeekday, loginAdmin, typeElevenAm } from './support';

test('F1: new patient and admission booked without error @regression', async ({ page }) => {
  await loginAdmin(page);
  const patientId = await createPatient(page);
  await openPatientTab(page, patientId, 'Admisión');
  await page.getByTestId('admission-new-button').click();
  await page.locator('[data-testid^="admission-host-radio-"]:not([disabled])').first().click();
  await digitarDataNoCampo(page, 'admission-date-input', futureWeekday(3, 1 + Math.floor(Math.random() * 50))); // one host: a fixed slot is busy on rerun
  await typeElevenAm(page, page.getByTestId('admission-time-input'));
  await page.getByTestId('admission-new-submit').click();
  await expect(page.getByTestId('admission-new-modal')).toHaveCount(0);
  await expect(page.locator('[data-testid^="admission-row-"]')).toHaveCount(1);
});
