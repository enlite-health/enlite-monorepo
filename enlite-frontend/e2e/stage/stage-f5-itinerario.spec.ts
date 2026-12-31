/**
 * Spec 142 CA-5 (RF-5): allocate the approved worker, then absence (nobody covers), substitution (another
 * person) and a single-turn change ("Cambiar" on an upcoming day). The substitution needs a second eligible
 * worker on the stage; without one the test fails at that combobox.
 */
import { expect, test, type Page } from '@playwright/test';
import { escolherNaListaAberta, escolherPrimeiroNoCombo } from '../helpers/combobox';
import { openFixedSchedule, openItineraryTab, openUpcomingDays } from '../helpers/itinerario-aba-e2e-helper';
import {
  abrirNuevaSustitucion, confirmarPedido, paso1QuienNoViene, paso2PorCuantoTiempo, paso3Nadie, paso4Motivo, siguiente,
} from '../helpers/itinerario-069-flow-helper';
import { approvedWorkerCase } from './flows';
import { futureWeekday, loginAdmin } from './support';

async function startRequest(page: Page, date: string): Promise<void> {
  await abrirNuevaSustitucion(page);
  const who = page.locator('[data-testid^="substitucion-quien-"]').first();
  const workerId = (await who.getAttribute('data-testid'))!.replace('substitucion-quien-', '');
  await paso1QuienNoViene(page, workerId);
  await paso2PorCuantoTiempo(page, 'ONE_DAY', date);
  await siguiente(page);
}

async function pickSomeoneElse(page: Page): Promise<void> {
  const mode = page.getByTestId('substitucion-cobertura-one');
  await mode.locator('label').click();
  expect(await escolherPrimeiroNoCombo(page, page.getByTestId('substitucion-persona'))).toBe(true);
  await expect(page.getByTestId('substitucion-persona-elegida')).toBeVisible();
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
  const { patientId, serviceId } = await approvedWorkerCase(page, browser, baseURL!);

  await openItineraryTab(page, patientId);
  await openFixedSchedule(page, serviceId);
  await page.locator('[data-testid^="itinerario-slot-editar-"]').first().click();
  const modal = page.getByTestId('itinerario-editar-modal');
  const worker = modal.getByTestId('itinerario-editar-prestador');
  await worker.click();
  await escolherNaListaAberta(page, worker, 'QA', { exato: false });
  const allocated = page.waitForResponse((r) => r.request().method() === 'POST' && /\/allocations$/.test(r.url()));
  await modal.getByTestId('itinerario-editar-guardar').click();
  expect((await allocated).status()).toBe(201);
  await expect(page.locator('[data-testid^="itinerario-slot-prestador-"]').first()).toBeVisible();

  // The service created by the flow has a Monday shift.
  await requestOneDay(page, patientId, serviceId, 1, paso3Nadie);
  await requestOneDay(page, patientId, serviceId, 2, pickSomeoneElse);

  await openItineraryTab(page, patientId);
  await openUpcomingDays(page, serviceId);
  await page.locator('[data-testid^="itinerario-proximo-cambiar-"]').first().click();
  await expect(page.getByTestId('substitucion-flujo')).toBeVisible();
  await pickSomeoneElse(page);
  await finishRequest(page);
});
