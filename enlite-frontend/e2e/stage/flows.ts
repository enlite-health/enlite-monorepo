/** The operator and worker chains that more than one stage spec needs. Everything goes through the screen. */
import { expect, type Browser, type Page } from '@playwright/test';
import { escolherNoCombo } from '../helpers/combobox';
import { preencherRecrutamentoPelaTela } from '../helpers/recruitment-fields-e2e';
import { digitarDataNoCampo, openFixedSchedule, openItineraryTab } from '../helpers/itinerario-aba-e2e-helper';
import { openKanban } from '../helpers/talentumWebhookHelper';
import { ChatPrestadoraPage, CriaVagaPeloPasso1Page, KanbanVagaPage, OperadorTalentumConfigPage } from '../prescreening/talentum-paridade-120-pages';
import { acceptNotice } from '../prescreening/chat-117-stack';
import { registerWorker, unmarkTestAccount, validateDocuments } from './register-worker';
import { dragAssistantsFabAway, futureWeekday, pickAddress, stamp, typeElevenAm, typeInto } from './support';

export const ADDRESS_QUERY = 'Av. Corrientes 1234, Buenos Aires';

/** A turn on `day` (0 = Sunday) instead of the default Monday one. Times are HH:MM in 5-minute steps. */
export interface StageShift {
  day: number;
  start: string;
  end: string;
}

export interface StageCase {
  patientId: string;
  serviceId: string;
}

export async function createPatient(page: Page): Promise<string> {
  await page.goto('/admin/patients');
  await page.getByTestId('new-patient-btn').click();
  await typeInto(page, page.getByTestId('pc-firstName'), 'Paciente');
  await typeInto(page, page.getByTestId('pc-lastName'), `Stage${stamp()} QA`);
  await escolherNoCombo(page, page.getByTestId('pc-country'), 'Argentina');
  await page.getByTestId('pc-save').click();
  await expect(page).toHaveURL(/\/admin\/patients\/[0-9a-f-]{36}/);
  return new URL(page.url()).pathname.split('/').pop()!;
}

export async function openPatientTab(page: Page, patientId: string, tab: string): Promise<void> {
  await page.goto(`/admin/patients/${patientId}`);
  await page.getByTestId('patient-profile-tabs').getByRole('button', { name: tab }).click();
}

/** Diagnosis is a gate of "activate recruitment"; added from the completeness checklist. */
export async function addDiagnosis(page: Page, patientId: string): Promise<void> {
  await page.goto(`/admin/patients/${patientId}`);
  await page.getByTestId('completeness-item').filter({ hasText: 'Diagnóstico' }).click();
  const drawer = page.getByTestId('patient-clinical-edit-drawer');
  await page.getByTestId('icd-search-input').click();
  await page.keyboard.type('esquizofrenia');
  const created = page.waitForResponse((r) => r.request().method() === 'POST' && /\/diagnoses$/.test(r.url()));
  await page.getByTestId('icd-search-option-0').click();
  expect((await created).ok()).toBe(true);
  await drawer.getByRole('button', { name: 'Cerrar' }).click();
}

/** Coverage is the other gate of "activate recruitment"; the card lives on the contracted-service tab. */
export async function addCoverage(page: Page, patientId: string): Promise<void> {
  await openPatientTab(page, patientId, 'Servicio Contratado');
  await page.getByTestId('edit-coverage-btn').click();
  const drawer = page.getByTestId('patient-coverage-edit-drawer');
  await page.locator('#pcv-codes').click();
  await page.locator('#pcv-codes').locator('..').getByRole('option', { name: 'OSDE', exact: true }).click();
  await expect(page.getByTestId('pcv-codes-selected')).toContainText('OSDE');
  await page.getByTestId('pcv-save').click();
  await expect(drawer).toHaveCount(0);
}

export async function addAddressAndService(page: Page, patientId: string, shift?: StageShift): Promise<string> {
  await openPatientTab(page, patientId, 'Servicio Contratado');
  await page.getByTestId('new-address-btn').click();
  await pickAddress(page, page.getByTestId('pad-address'), ADDRESS_QUERY);
  await page.getByTestId('pad-save').click();
  await expect(page.getByTestId('patient-address-drawer')).toHaveCount(0);

  await page.getByTestId('new-service-btn').click();
  await escolherNoCombo(page, page.getByTestId('svc-code-1'), 'Acompañante Terapéutico');
  // Single-choice combo: escolherPrimeiroNoCombo ends with Escape, which here hits the drawer itself.
  await page.getByTestId('svc-addressId-1').click();
  await page.getByRole('option', { name: /Corrientes/i }).click();
  await expect(page.getByTestId('svc-addressId-1')).toContainText('Corrientes');
  await page.getByTestId(`svc-shift-add-1-${shift?.day ?? 1}`).click(); // 1 = Monday
  if (shift) {
    for (const edge of ['start', 'end'] as const) {
      const field = page.getByTestId(`svc-shift-${edge}-1-${shift.day}-0`);
      await field.click();
      await page.getByTestId(`svc-shift-${edge}-1-${shift.day}-0-option-${shift[edge]}`).click();
      await expect(field).toContainText(shift[edge]);
    }
  }
  await preencherRecrutamentoPelaTela(page, 1);
  const created = page.waitForResponse((r) => r.request().method() === 'POST' && /\/contracted-services$/.test(r.url()));
  await page.getByTestId('contracted-service-new-save').click();
  const serviceId = ((await (await created).json()) as { data: { id: string } }).data.id;
  // After the create the drawer stays open in edit mode; other panels also have a "Cerrar" button.
  await page.getByRole('dialog', { name: 'Editar servicio contratado' }).getByRole('button', { name: 'Cerrar' }).click();
  return serviceId;
}

export async function createCase(page: Page, shift?: StageShift): Promise<StageCase> {
  const patientId = await createPatient(page);
  await addDiagnosis(page, patientId);
  await addCoverage(page, patientId);
  const serviceId = await addAddressAndService(page, patientId, shift);
  return { patientId, serviceId };
}

/** Rocket -> draft -> step 1 -> prescreening questions -> Publicar. Returns the vacancy id. */
export async function publishVacancy(page: Page, { patientId, serviceId }: StageCase): Promise<string> {
  const creation = new CriaVagaPeloPasso1Page(page, patientId);
  const vacancyId = await creation.clicarFoguete(serviceId);
  await creation.completarPasso1(vacancyId, '5000');
  const config = new OperadorTalentumConfigPage(page, vacancyId);
  await config.descartarSugestoes();
  // Page-object method (clicks and keyboard only), not Playwright's Locator fill.
  await config.fill([{ text: '¿Tenés disponibilidad part-time?', expected: 'Sí, tengo disponibilidad part-time', weight: 5 }]);
  await config.publicar();
  return vacancyId;
}

/** CA-4: the public page offers the application (`can_apply`). */
export async function expectCanApply(page: Page, vacancyId: string): Promise<void> {
  await expect(async () => {
    await page.goto(`/vacantes/${vacancyId}`);
    await expect(page.getByRole('button', { name: 'Postularse' })).toBeEnabled({ timeout: 10_000 });
  }).toPass({ timeout: 120_000 });
}

/** A freshly registered worker applies and answers the prescreening chat, in its own browser context. */
export async function applyAndAnswer(admin: Page, browser: Browser, baseURL: string, vacancyId: string): Promise<void> {
  const context = await browser.newContext({ baseURL, viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  const workerId = await registerWorker(page);
  await unmarkTestAccount(admin, workerId);
  await validateDocuments(admin);
  await expectCanApply(page, vacancyId);
  await page.getByRole('button', { name: 'Postularse' }).click();
  await acceptNotice(page);
  await page.getByTestId('chat-entry-start').click();
  const chat = new ChatPrestadoraPage(page);
  await expect(chat.progress()).toBeVisible();
  await chat.responder('Sí, tengo disponibilidad completa para trabajar part-time.');
  await expect(chat.fecho()).toBeVisible({ timeout: 120_000 });
  await context.close();
}

/** The only card of a brand-new vacancy reaches "Completado" (prescreening event consumed). Returns its testid. */
export async function waitForCompletedCard(page: Page, vacancyId: string): Promise<string> {
  const kanban = new KanbanVagaPage(page, vacancyId);
  const cards = kanban.coluna('COMPLETED').locator('[data-testid^="kanban-card-"]');
  await expect(async () => {
    await kanban.abrir();
    await expect(cards.first()).toBeVisible({ timeout: 10_000 });
  }).toPass({ timeout: 180_000 });
  return (await cards.first().getAttribute('data-testid'))!;
}

export async function createEnquadre(page: Page, vacancyId: string): Promise<void> {
  await page.goto(`/admin/vacancies/${vacancyId}`);
  await dragAssistantsFabAway(page); // it covers "Crear" in the event drawer
  await page.getByTestId('vacancy-tab-enquadre').click();
  await page.getByTestId('enquadre-create-button').or(page.getByTestId('enquadre-empty-create-button')).first().click();
  await page.locator('[data-testid^="enquadre-create-host-radio-"]:not([disabled])').first().click();
  await digitarDataNoCampo(page, 'enquadre-create-date-input', futureWeekday(2));
  await typeElevenAm(page, page.getByTestId('enquadre-create-time-input'));
  await page.locator('[data-testid^="enquadre-create-worker-checkbox-"]').first().click();
  await page.getByTestId('enquadre-create-submit').click();
  await expect(page.locator('[data-testid^="enquadre-event-row-"]').first()).toBeVisible();
}

/** "Move to" menu -> Seleccionados -> role (titular) -> reason, when the funnel jump asks for one. */
export async function approve(page: Page, vacancyId: string, cardTestId: string): Promise<void> {
  await openKanban(page, vacancyId);
  await page.getByTestId(cardTestId).first().getByTestId('move-to-button').first().click();
  await page.getByTestId('move-to-option-SELECTED').click();
  await page.getByTestId('role-option-titular').getByRole('radio').click();
  await page.getByTestId('role-confirm').click();
  const reason = page.getByTestId('move-reason-modal');
  const column = page.getByTestId('kanban-column-SELECTED').getByTestId(cardTestId).first();
  await expect(reason.or(column).first()).toBeVisible();
  if (await reason.isVisible()) {
    await page.getByTestId('move-reason-option-indicacao-da-equipe').click();
    await page.getByTestId('move-reason-confirm').click();
  }
  await expect(column).toBeVisible();
}

/** A new applicant goes through the whole chain and joins the service team of the vacancy. */
export async function addApprovedWorker(page: Page, browser: Browser, baseURL: string, vacancyId: string): Promise<void> {
  await applyAndAnswer(page, browser, baseURL, vacancyId);
  const card = await waitForCompletedCard(page, vacancyId);
  await createEnquadre(page, vacancyId);
  await approve(page, vacancyId, card);
}

/** F4 + F6 as one chain: publish, apply, prescreen, enquadre, approve. */
export async function approvedWorkerCase(page: Page, browser: Browser, baseURL: string): Promise<StageCase & { vacancyId: string }> {
  const stageCase = await createCase(page);
  const vacancyId = await publishVacancy(page, stageCase);
  await addApprovedWorker(page, browser, baseURL, vacancyId);
  return { ...stageCase, vacancyId };
}

/** Puts an approved worker of the team on the first shift of the service's fixed schedule; returns the request body. */
export async function allocateFirstShift(page: Page, patientId: string, serviceId: string): Promise<string | null> {
  await openItineraryTab(page, patientId);
  await openFixedSchedule(page, serviceId);
  await page.locator('[data-testid^="itinerario-slot-editar-"]').first().click();
  const modal = page.getByTestId('itinerario-editar-modal');
  await modal.getByTestId('itinerario-editar-prestador').click();
  await page.getByRole('option', { name: 'QA' }).first().click();
  const allocated = page.waitForResponse((r) => r.request().method() === 'POST' && /\/allocations$/.test(r.url()));
  await modal.getByTestId('itinerario-editar-guardar').click();
  const allocation = await allocated;
  expect(allocation.status()).toBe(201);
  return allocation.request().postData();
}
