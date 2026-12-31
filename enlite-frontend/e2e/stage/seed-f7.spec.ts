/**
 * Data for .maestro/stage/stage-f7-app.yaml (enlite-app, spec 142 F7), all through the screen: a new worker allocated to
 * a shift that starts TODAY in ~30 minutes (inside the 60-minute check-in window), plus a second vacancy not applied to.
 */
import { expect, test } from '@playwright/test';
import { openFixedSchedule, openItineraryTab } from '../helpers/itinerario-aba-e2e-helper';
import { addApprovedWorker, createCase, expectCanApply, publishVacancy } from './flows';
import { loginAdmin } from './support';

test('seed F7: shift today and a second vacancy', async ({ page, browser, baseURL }) => {
  page.on('request', (r) => {
    if (r.method() === 'POST' && /\/addresses$/.test(r.url())) console.log(`[stage-data] address ${r.postData()}`);
  });
  await loginAdmin(page);
  const soon = new Date(Math.ceil((Date.now() + 30 * 60_000) / 300_000) * 300_000);
  const start = soon.toLocaleTimeString('en-GB', { timeZone: 'America/Argentina/Buenos_Aires', hour: '2-digit', minute: '2-digit' });
  const day = new Date(soon.toLocaleString('en-US', { timeZone: 'America/Argentina/Buenos_Aires' })).getDay();
  const shiftCase = await createCase(page, { day, start, end: '23:55' }); // shortcut: fails if run after ~23:20 in Buenos Aires
  await addApprovedWorker(page, browser, baseURL!, await publishVacancy(page, shiftCase));

  await openItineraryTab(page, shiftCase.patientId);
  await openFixedSchedule(page, shiftCase.serviceId);
  await page.locator('[data-testid^="itinerario-slot-editar-"]').first().click();
  const modal = page.getByTestId('itinerario-editar-modal');
  await modal.getByTestId('itinerario-editar-prestador').click();
  await page.getByRole('option', { name: 'QA' }).first().click();
  const allocated = page.waitForResponse((r) => r.request().method() === 'POST' && /\/allocations$/.test(r.url()));
  await modal.getByTestId('itinerario-editar-guardar').click();
  const allocation = await allocated;
  expect(allocation.status()).toBe(201);
  console.log(`[stage-data] patient ${shiftCase.patientId} shift day ${day} ${start} allocation ${allocation.request().postData()}`);

  const vacancyId = await publishVacancy(page, await createCase(page));
  await expectCanApply(page, vacancyId);
  console.log(`[stage-data] second vacancy ${vacancyId} public page: ${(await page.locator('body').innerText()).replace(/\s+/g, ' ').slice(0, 700)}`);
});
