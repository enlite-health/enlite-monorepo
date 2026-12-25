/**
 * prescreening-chat.regression.ts — spec 120, DF-13 (T709). Roda SÓ DEPOIS da virada (Fase 8).
 *
 * Jornada: vaga is_test + worker is_test REGISTERED → Publicar (salva o questionário, que carrega
 * no serviço de prescreening) → worker entra pela TELA de login, aceita o aviso, responde o chat →
 * veredito → o card sai de INICIADO e aparece numa coluna, lido pela TELA do Kanban (admin).
 *
 * Regras: só vaga e conta `is_test` (teste nunca toca canal real); o lembrete NÃO é exercido aqui
 * (a rota é OIDC de serviço; o `skipped(is_test)` é provado no teste do serviço). As respostas são
 * frases sintéticas fixas — nenhum texto de candidato real. Limpeza em `cleanupPrescreeningFixtures`
 * (testada por unidade) + ledger do globalTeardown.
 */
import path from 'path';
import { fileURLToPath } from 'url';
import { test, expect, type APIRequestContext, type Page } from '@playwright/test';
import { newAdminApiContext } from '../src/support/adminApi';
import { signUpWorker, newWorkerApiContext, deleteWorkerAuthAccount } from '../src/support/workerApi';
import { uniqueArMobile, completeCaregiverRegistration } from '../src/support/workerRegistration';
import { createVacancy, initWorker } from '../src/support/trackedCreate';
import { getTestPatient } from '../src/support/testPatient';
import { cleanupPrescreeningFixtures } from '../src/support/prescreeningCleanup';
import { loadTestQuestionnaire } from '../src/support/prescreeningQuestionnaire';

const ADMIN_AUTH_FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '.auth', 'admin.json');
const WORKER_PASSWORD = process.env.E2E_WORKER_PASSWORD ?? 'E2eProdWorker!2026#throwaway';
const WORKER_EMAIL = `gabriel+e2e-worker-chat-${Date.now()}@gmail.com`;
const VERDICT_STAGES = ['QUALIFIED', 'NOT_QUALIFIED', 'IN_DOUBT'];
const ANSWERS = ['Sí, tengo experiencia previa en el rol.', 'Sí, puedo trabajar sábados y domingos.'];

interface FunnelItem { id: string; workerId: string | null; internalStage: string | null }
interface FunnelBody { data: { stages: Record<string, FunnelItem[]> } }

// `last`: na última resposta a sessão vira COMPLETED e o ChatScreen DESMONTA o composer
// (`active` = activeQuestion nulo → renderiza só ChatComposerNote; ChatScreen.tsx:111) — o textbox
// some, então `toHaveValue('')` nunca resolve. Nos turnos anteriores o composer fica e esvazia.
async function say(page: Page, text: string, last = false): Promise<void> {
  const composerBox = page.getByTestId('chat-composer');
  const composer = composerBox.getByRole('textbox');
  await composer.click();
  await page.keyboard.type(text);
  await page.getByTestId('chat-send').click();
  if (last) await expect(composerBox, 'sessão COMPLETED: o composer é desmontado').toHaveCount(0, { timeout: 30_000 });
  else await expect(composer).toHaveValue('', { timeout: 30_000 });
  await expect(page.getByTestId('chat-typing')).toHaveCount(0, { timeout: 60_000 });
}

test.describe('Prescreening chat — Publicar → chat → veredito → card (vaga e worker is_test)', () => {
  let adminCtx: APIRequestContext | undefined;
  let workerCtx: APIRequestContext | undefined;
  let workerIdToken: string | undefined;
  let workerId: string | undefined;
  let vacancyId: string | undefined;

  test.afterAll(async () => {
    try {
      await cleanupPrescreeningFixtures(adminCtx ?? (await newAdminApiContext()), { workerId, vacancyId });
    } finally {
      try {
        if (workerIdToken) await deleteWorkerAuthAccount(workerIdToken);
      } finally {
        await workerCtx?.dispose();
        await adminCtx?.dispose();
      }
    }
  });

  test('worker is_test conversa no chat e o card chega a uma coluna de veredito', async ({ page, browser }) => {
    test.setTimeout(240_000);
    test.skip(!process.env.E2E_ADMIN_EMAIL || !process.env.FIREBASE_API_KEY, 'requer E2E_ADMIN_EMAIL + FIREBASE_API_KEY');

    // Setup via API: worker is_test REGISTERED.
    const { idToken, localId } = await signUpWorker(WORKER_EMAIL, WORKER_PASSWORD);
    workerIdToken = idToken;
    workerCtx = await newWorkerApiContext(idToken);
    const initRes = await initWorker(workerCtx, { authUid: localId, email: WORKER_EMAIL, lgpdOptIn: true, country: 'AR' });
    expect(initRes.status(), 'POST /api/workers/init (201)').toBe(201);
    workerId = ((await initRes.json()) as { data: { worker: { id: string } } }).data.worker.id;
    adminCtx = await newAdminApiContext();
    const flag = await adminCtx.patch(`/api/admin/workers/${workerId}/test-flag`, { data: { isTest: true } });
    expect(flag.status(), 'PATCH test-flag (200): conta is_test').toBe(200);
    await completeCaregiverRegistration(workerCtx, uniqueArMobile());

    // Vaga is_test + Publicar (salva o questionário).
    const patient = getTestPatient();
    const createRes = await createVacancy(adminCtx, {
      case_number: patient.caseNumber ?? 0, patient_id: patient.id, is_test: true, is_draft: false,
      required_professions: ['PSYCHOLOGIST'], age_range_min: 25, age_range_max: 60, providers_needed: '1',
    });
    expect(createRes.status(), 'POST /api/admin/vacancies (201)').toBe(201);
    const created = (await createRes.json()) as { data: { id: string; is_test: boolean } };
    vacancyId = created.data.id;
    expect(created.data.is_test, 'vaga is_test=true').toBe(true);
    await loadTestQuestionnaire(adminCtx, vacancyId);

    // Chat pela TELA, como a prestadora.
    await page.goto('/login?next=%2F');
    await page.locator('input[type="email"]').click();
    await page.keyboard.type(WORKER_EMAIL);
    await page.locator('input[type="password"]').click();
    await page.keyboard.type(WORKER_PASSWORD);
    await page.locator('button[type="submit"]').click();
    await expect(page).not.toHaveURL(/\/login/, { timeout: 30_000 });
    await page.goto(`/vacantes/${vacancyId}/prescreening`);
    const accept = page.getByTestId('prescreening-notice-accept');
    await expect(accept).toBeVisible({ timeout: 30_000 });
    await accept.click();
    await page.getByTestId('chat-entry-start').click();
    await expect(page.getByTestId('chat-progress')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('chat-typing')).toHaveCount(0, { timeout: 60_000 });
    for (const [i, a] of ANSWERS.entries()) await say(page, a, i === ANSWERS.length - 1);

    // Veredito: o funil sai de INICIADO para uma etapa de veredito.
    let item: FunnelItem | undefined;
    await expect.poll(async () => {
      const body = (await (await adminCtx!.get(`/api/admin/vacancies/${vacancyId}/funnel`)).json()) as FunnelBody;
      item = Object.values(body.data.stages).flat().find((i) => i.workerId === workerId);
      return item?.internalStage ?? null;
    }, { timeout: 120_000, message: 'o veredito move o card para QUALIFIED/NOT_QUALIFIED/IN_DOUBT' }).toMatch(new RegExp(`^(${VERDICT_STAGES.join('|')})$`));

    // O mesmo card, lido pela TELA do Kanban (admin).
    const ctx = await browser.newContext({ storageState: ADMIN_AUTH_FILE });
    try {
      const admin = await ctx.newPage();
      await admin.goto(`/admin/vacancies/${vacancyId}`);
      await admin.getByRole('button', { name: 'Kanban' }).click();
      const card = admin.getByTestId(`kanban-card-${item!.id}`);
      await expect(card, 'o card aparece no Kanban').toBeVisible({ timeout: 30_000 });
      const column = admin.locator('[data-testid^="kanban-column-"]').filter({ has: card });
      await expect(column, 'o card está dentro de uma coluna').toHaveCount(1);
    } finally {
      await ctx.close();
    }
  });
});
