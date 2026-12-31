/**
 * Spec 142 CA-5 (RF-5): allocate the approved worker, then absence (nobody covers), substitution (another
 * person) and a single-turn change ("Cambiar" on an upcoming day). Cover candidates are the service team, so the
 * run approves a second worker on the same vacancy.
 */
import { expect, test, type Page } from '@playwright/test';
import { openFixedSchedule, openItineraryTab, openUpcomingDays } from '../helpers/itinerario-aba-e2e-helper';
import {
  abrirNuevaSustitucion, confirmarPedido, paso1QuienNoViene, paso2PorCuantoTiempo, paso3Nadie, paso3UnaPersona, paso4Motivo, siguiente,
} from '../helpers/itinerario-069-flow-helper';
import { addApprovedWorker, approvedWorkerCase } from './flows';
import { futureWeekday, loginAdmin } from './support';

async function startRequest(page: Page, date: string): Promise<void> {
  await abrirNuevaSustitucion(page);
  // Person rows only: "-cargando" / "-error" / "-vacio" share the prefix.
  const who = page.locator('[data-testid^="substitucion-quien-"][data-selected]').first();
  const workerId = (await who.getAttribute('data-testid'))!.replace('substitucion-quien-', '');
  await paso1QuienNoViene(page, workerId);
  await paso2PorCuantoTiempo(page, 'ONE_DAY', date);
  await siguiente(page);
}

async function finishRequest(page: Page): Promise<void> {
  await siguiente(page);
  await paso4Motivo(page, 'OTHER');
  expect((await confirmarPedido(page)).status()).toBe(201);
  await expect(page.getByTestId('substitucion-flujo')).toHaveCount(0);
}

async function requestOneDay(
  page: Page, patientId: string, serviceId: string, weeksAhead: number, pickCover: (page: Page) => Promise<unknown>,
): Promise<void> {
  await openItineraryTab(page, patientId);
  await openUpcomingDays(page, serviceId);
  await startRequest(page, futureWeekday(1, weeksAhead));
  await pickCover(page);
  await finishRequest(page);
}

test('F5: allocation, absence, substitution and turn change @regression', async ({ page, browser, baseURL }) => {
  await loginAdmin(page);
  const { patientId, serviceId, vacancyId } = await approvedWorkerCase(page, browser, baseURL!);
  await addApprovedWorker(page, browser, baseURL!, vacancyId);

  await openItineraryTab(page, patientId);
  await openFixedSchedule(page, serviceId);
  await page.locator('[data-testid^="itinerario-slot-editar-"]').first().click();
  const modal = page.getByTestId('itinerario-editar-modal');
  const worker = modal.getByTestId('itinerario-editar-prestador');
  await worker.click();
  await page.getByRole('option', { name: 'QA' }).first().click(); // the team has two QA workers
  const allocated = page.waitForResponse((r) => r.request().method() === 'POST' && /\/allocations$/.test(r.url()));
  await modal.getByTestId('itinerario-editar-guardar').click();
  const allocation = await allocated;
  expect(allocation.status()).toBe(201);
  console.log(`[stage-data] patient ${patientId} service ${serviceId} allocation ${allocation.request().postData()}`);
  await expect(page.locator('[data-testid^="itinerario-slot-prestador-"]').first()).toBeVisible();

  // The service created by the flow has a Monday shift.
  await requestOneDay(page, patientId, serviceId, 1, paso3Nadie);
  await requestOneDay(page, patientId, serviceId, 2, paso3UnaPersona);

  await openItineraryTab(page, patientId);
  await openUpcomingDays(page, serviceId);
  // "Próximos días" shows one week at a time; this one has no Monday left, and the next is still the titular's.
  await page.getByTestId('itinerario-semana-seguinte').click();
  const upcoming = page.getByTestId('itinerario-proximos-tabela');
  const change = page.locator('[data-testid^="itinerario-proximo-cambiar-"]').first();
  await expect(change).toBeVisible();
  await expect(upcoming).not.toContainText('Sustitución');
  await change.click();
  await expect(page.getByTestId('substitucion-flujo')).toBeVisible();
  await paso3UnaPersona(page);
  await finishRequest(page);
  await expect(upcoming).toContainText('Sustitución');
  console.log(`[stage-data] next week's row: ${(await upcoming.innerText()).replace(/\s+/g, ' ')}`);
});
