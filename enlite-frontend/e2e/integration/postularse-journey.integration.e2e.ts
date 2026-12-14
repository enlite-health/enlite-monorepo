/**
 * postularse-journey.integration.e2e.ts @integration
 *
 * Real-stack, real-screens journey of a worker postulating to a public vacancy.
 * Frontend real + backend real (USE_MOCK_AUTH=true) + Postgres real. The worker
 * is NOT injected into the DB — it registers THROUGH the real UI (form fields,
 * MultiSelects, availability slots, document uploads), exactly like a human.
 *
 * ATUALIZAÇÃO spec 118 (DF-3, T601): Postularse NAVEGA para /vacantes/:id/prescreening (o chat do app); não chama mais track-channel
 * nem abre a Talentum/WhatsApp. Por isso saíram desta jornada o bloqueio 403 com modal de pendências (passos 3-4 antigos) e a
 * asserção "window.open com a URL da Talentum + worker vira REGISTERED" (a promoção vinha do gate do track-channel — o chat de
 * prescreening trata o cadastro incompleto na própria tela, F14).
 *
 * Covers, end-to-end, for BOTH professions (AT and CAREGIVER/Cuidador):
 *   1. Anonymous → clicks Postularse → "Registro requerido" (login warning), nothing navigates
 *   2. Registers (login) → worker auto-provisioned in INCOMPLETE_REGISTER
 *   3. Postularse with empty profile → navigates to /vacantes/:id/prescreening (no track-channel, no new tab)
 *   4. Completes the mandatory registration via the real screens (General + address + availability + required docs)
 *   5. Postularse again → navigates to /vacantes/:id/prescreening (no track-channel, no new tab)
 *
 * Pré-condições:
 *   cd worker-functions && docker compose -f docker-compose.yml -f docker-compose.test.yml up -d postgres api
 *   cd enlite-frontend && pnpm dev
 * Run: pnpm test:e2e:integration
 */

import { test, expect, type Page } from '@playwright/test';
import {
  insertMinimalVacancy,
  cleanupMinimalVacancy,
  cleanupWorkerByAuthUid,
} from '../helpers/eligibility-worker-helper';
import { loginNewWorker } from '../helpers/worker-realreg-auth-helper';
import { installGoogleMapsFake } from '../helpers/google-maps-fake';
import {
  fillGeneralInfo,
  fillServiceAddress,
  fillAvailability,
  uploadRequiredDocs,
  type Profession,
} from '../helpers/worker-registration-ui-helper';

const WHATSAPP_URL = 'https://wa.me/5491155550123';

test.describe('@integration Postularse journey — real screens (AT + Cuidador)', () => {
  let vacancyId: string;
  const authUids: string[] = [];

  test.beforeAll(() => {
    vacancyId = insertMinimalVacancy({ talentumWhatsappUrl: WHATSAPP_URL });
  });

  test.afterAll(() => {
    for (const uid of authUids) cleanupWorkerByAuthUid(uid);
    cleanupMinimalVacancy(vacancyId);
  });

  /** Counts requests to track-channel (spec 118: the button must never call it). */
  function instrument(page: Page): { trackCalls: () => number } {
    let n = 0;
    page.on('request', (r) => {
      if (r.url().includes('/api/worker-applications/track-channel')) n += 1;
    });
    return { trackCalls: () => n };
  }

  async function openedUrls(page: Page): Promise<string[]> {
    return page.evaluate(() => (window as unknown as { __openedUrls?: string[] }).__openedUrls ?? []);
  }

  async function gotoVacancyAndPostularse(page: Page): Promise<void> {
    await page.goto(`/vacantes/${vacancyId}`, { waitUntil: 'networkidle', timeout: 30_000 });
    const btn = page.getByRole('button', { name: /Postularse/i });
    await expect(btn).toBeVisible({ timeout: 15_000 });
    await btn.click();
  }

  async function runJourney(page: Page, profession: Profession): Promise<void> {
    test.setTimeout(180_000);
    const slug = profession.toLowerCase();
    const authUid = `e2e-journey-${slug}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const email = `${authUid}@test.local`;
    authUids.push(authUid);

    // Capture window.open (the WhatsApp redirect) without opening real tabs.
    await page.addInitScript(() => {
      (window as unknown as { __openedUrls: string[] }).__openedUrls = [];
      window.open = ((u?: string | URL) => {
        (window as unknown as { __openedUrls: string[] }).__openedUrls.push(String(u));
        return null;
      }) as typeof window.open;
    });
    await installGoogleMapsFake(page);
    const { trackCalls } = instrument(page);

    // ── 1. Anonymous → login warning ─────────────────────────────────────────
    await gotoVacancyAndPostularse(page);
    await expect(page.locator('text=/Registro requerido/i').first()).toBeVisible({ timeout: 10_000 });
    await expect(page.getByRole('button', { name: /Registrarse/i })).toBeVisible({ timeout: 5_000 });
    expect(await openedUrls(page), 'no WhatsApp before registration').toHaveLength(0);

    // ── 2. Register (login) → worker provisioned INCOMPLETE_REGISTER ──────────
    await loginNewWorker(page, authUid, email);

    // ── 3. Empty profile → still goes to the prescreening chat (it handles incomplete registration itself) ──
    await gotoVacancyAndPostularse(page);
    await expect(page, 'Postularse → chat de prescreening').toHaveURL(new RegExp(`/vacantes/${vacancyId}/prescreening$`), { timeout: 15_000 });
    expect(trackCalls(), 'the button never calls track-channel').toBe(0);
    expect(await openedUrls(page), 'no Talentum/WhatsApp tab').toHaveLength(0);

    // ── 4. Complete the mandatory registration via the real screens ───────────
    await fillGeneralInfo(page, profession);
    await fillServiceAddress(page);
    await fillAvailability(page);
    await uploadRequiredDocs(page, profession);

    // ── 5. Postularse → prescreening chat ─────────────────────────────────────
    await gotoVacancyAndPostularse(page);
    await expect(page, 'Postularse → chat de prescreening').toHaveURL(new RegExp(`/vacantes/${vacancyId}/prescreening$`), { timeout: 15_000 });
    expect(trackCalls(), 'the button never calls track-channel').toBe(0);
    expect(await openedUrls(page), 'no Talentum/WhatsApp tab').toHaveLength(0);
    await expect(page.locator('text=/Registro incompleto/i')).toHaveCount(0);
  }

  test('Cuidador (CAREGIVER): no-reg → login → completa → chat de prescreening', async ({ page }) => {
    await runJourney(page, 'CAREGIVER');
  });

  test('Acompañante Terapéutico (AT): no-reg → login → completa → chat de prescreening', async ({ page }) => {
    await runJourney(page, 'AT');
  });
});
