/**
 * public-vacancy.e2e.ts
 *
 * Playwright E2E — Página pública de vaga (/vacantes/:id)
 *
 * Cenários cobertos:
 *   1. Exibe página com dados da vaga corretamente
 *   2. Exibe estado "vaga não encontrada" para ID inexistente
 *   3. Worker não autenticado clica "Postularse" → modal aparece
 *   4. Worker não autenticado clica "Registrarse" no modal → navega para /register
 *   6. Worker autenticado clica "Postularse" → navega para /vacantes/:id/prescreening (spec 118 DF-3; 5 e 7 antigos removidos)
 */

import { test, expect, Page, Route } from '@playwright/test';

// Real Firebase API key used by the frontend (matches VITE_FIREBASE_API_KEY in .env)
const FRONTEND_API_KEY = 'AIzaSyByRp-NCY0m12iEoKyuIrV6vR49MZateXI';

// ── Fixtures de dados mockados ────────────────────────────────────────────────

const MOCK_VACANCY_ID = 'bbbbbbbb-0001-0001-0001-bbbbbbbbbbbb';

const MOCK_VACANCY = {
  id: MOCK_VACANCY_ID,
  case_number: 226,
  vacancy_number: 2208,
  title: 'CASO 226 Acompañante Terapéutico',
  status: 'BUSQUEDA',
  dependency_level: 'Grau de Dependência',
  pathology_types: 'Patologias e transtornos neurológicos',
  required_professions: ['Acompañante Terapéutico'],
  required_sex: 'Mujer',
  age_range_min: 80,
  age_range_max: null,
  worker_attributes:
    'É solicitado uma AT mulher, com capacidade de auxiliar o senhor a reativar atividades cotidianas',
  schedule: {
    domingo: [
      { start: '11:00h', end: '13:00h' },
      { start: '21:00h', end: '08:00h' },
    ],
    lunes: [{ start: '11:00h', end: '13:00h' }],
    martes: [
      { start: '11:00h', end: '13:00h' },
      { start: '21:00h', end: '08:00h' },
    ],
    miercoles: [{ start: '21:00h', end: '08:00h' }],
  },
  schedule_days_hours: 'Dom-Qua variado',
  service_device_types: ['Domiciliar'],
  salary_text: 'A convenir',
  talentum_description:
    'Buscamos Acompanhantes Terapêuticos mulheres para acompanhar adultos com mais de 80 anos.',
  can_apply: true,
  patient_zone: 'Buenos Aires, Comuna 10',
  country: 'Argentina',
  created_at: '2026-04-01T00:00:00Z',
};

const MOCK_WORKER_COMPLETE = {
  id: 'worker-e2e-complete',
  authUid: 'uid-e2e-complete',
  email: 'complete@test.com',
  currentStep: 5,
  status: 'REGISTERED',
  registrationCompleted: true,
  country: 'AR',
  timezone: 'America/Argentina/Buenos_Aires',
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
};

const MOCK_DOCS_COMPLETE = {
  id: 'docs-complete',
  workerId: 'worker-e2e-complete',
  resumeCvUrl: 'https://storage.googleapis.com/mock/resume.pdf',
  identityDocumentUrl: 'https://storage.googleapis.com/mock/identity.pdf',
  criminalRecordUrl: 'https://storage.googleapis.com/mock/criminal.pdf',
  professionalRegistrationUrl: 'https://storage.googleapis.com/mock/registration.pdf',
  liabilityInsuranceUrl: 'https://storage.googleapis.com/mock/insurance.pdf',
  documentsStatus: 'approved',
  submittedAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
};

// ── Helpers ───────────────────────────────────────────────────────────────────

/** Mocks the public vacancy API endpoint with a successful response. */
async function mockVacancySuccess(page: Page): Promise<void> {
  await page.route(`**/api/vacancies/${MOCK_VACANCY_ID}`, (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ success: true, data: MOCK_VACANCY }),
    }),
  );
}

/** Mocks the public vacancy API endpoint with a 404 response. */
async function mockVacancyNotFound(page: Page): Promise<void> {
  await page.route('**/api/vacancies/nonexistent-id', (route) =>
    route.fulfill({
      status: 404,
      contentType: 'application/json',
      body: JSON.stringify({ success: false, error: 'Vacancy not found' }),
    }),
  );
}

// ── Fake worker auth (no Firebase Emulator) ───────────────────────────────────

const MOCK_WORKER_UID = 'fake-worker-uid-e2e-public';
const MOCK_WORKER_EMAIL = 'fake.worker@e2e.public.test';

const FAKE_WORKER_ID_TOKEN =
  'eyJhbGciOiJub25lIiwidHlwIjoiSldUIn0.' +
  Buffer.from(
    JSON.stringify({
      sub: MOCK_WORKER_UID,
      email: MOCK_WORKER_EMAIL,
      iss: 'https://securetoken.google.com/enlite-prd',
      aud: 'enlite-prd',
      iat: Math.floor(Date.now() / 1000),
      exp: Math.floor(Date.now() / 1000) + 3600,
    }),
  ).toString('base64url') +
  '.';

/**
 * Faz login de worker via UI (/login) com fake Firebase auth (sem emulator).
 * Após o login, o Firebase SDK reconhece o usuário como autenticado via
 * onAuthStateChanged. Inclui mock de /api/admin/auth/profile para evitar
 * redirect de admin.
 */
async function createWorkerAndLogin(page: Page): Promise<void> {
  // Intercept Firebase Identity Toolkit calls
  await page.route('**/identitytoolkit.googleapis.com/**', async (route: Route) => {
    const url = route.request().url();
    if (url.includes('signInWithPassword') || url.includes('signUp')) {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          localId: MOCK_WORKER_UID,
          email: MOCK_WORKER_EMAIL,
          idToken: FAKE_WORKER_ID_TOKEN,
          refreshToken: 'fake-worker-refresh-token',
          expiresIn: '3600',
          registered: true,
        }),
      });
      return;
    }
    if (url.includes('token') || url.includes('securetoken')) {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          id_token: FAKE_WORKER_ID_TOKEN,
          access_token: FAKE_WORKER_ID_TOKEN,
          expires_in: '3600',
          token_type: 'Bearer',
          refresh_token: 'fake-worker-refresh-token',
        }),
      });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        users: [{ localId: MOCK_WORKER_UID, email: MOCK_WORKER_EMAIL, emailVerified: true }],
      }),
    });
  });

  await page.route('**/securetoken.googleapis.com/**', async (route: Route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        id_token: FAKE_WORKER_ID_TOKEN,
        expires_in: '3600',
        token_type: 'Bearer',
        refresh_token: 'fake-worker-refresh-token',
      }),
    });
  });

  // Admin profile deve retornar 401 para não redirecionar como admin
  await page.route('**/api/admin/auth/profile', (route) =>
    route.fulfill({
      status: 401,
      contentType: 'application/json',
      body: JSON.stringify({ success: false, error: 'Unauthorized' }),
    }),
  );

  // Mock initWorker — chamado após login para vincular worker
  await page.route('**/api/workers/init', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ success: true, data: { id: MOCK_WORKER_UID } }),
    }),
  );

  // Mock worker APIs called by WorkerHome after login
  // Mock APIs chamadas pelo WorkerHome após login
  await page.route('**/api/workers/me', (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    if (route.request().url().includes('/documents') || route.request().url().includes('/availability')) {
      return route.continue();
    }
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        success: true,
        data: {
          id: MOCK_WORKER_UID, email: MOCK_WORKER_EMAIL,
          firstName: null, lastName: null, birthDate: null,
          sex: null, gender: null, documentType: null, documentNumber: null,
          languages: [], profession: null, knowledgeLevel: null,
          experienceTypes: [], yearsExperience: null, preferredTypes: [],
          preferredAgeRange: [], serviceAddress: null, serviceRadiusKm: null,
          currentStep: 1, registrationCompleted: false,
        },
      }),
    });
  });
  await page.route('**/api/workers/me/availability', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ success: true, data: [] }),
    }),
  );
  await page.route('**/api/workers/me/documents', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ success: true, data: null }),
    }),
  );

  // Login via UI no /login (worker login page)
  await page.goto('/login');
  await page.locator('input[type="email"]').fill(MOCK_WORKER_EMAIL);
  await page.locator('input[type="password"]').fill('TestWorker123!');
  await page.locator('button[type="submit"]').click();

  // Aguardar redirecionamento após login (sai de /login)
  await expect(page).not.toHaveURL(/.*\/login/, { timeout: 20000 });
}

// ── Testes ────────────────────────────────────────────────────────────────────

test.describe('PublicVacancyPage', () => {
  test.setTimeout(60000);

  // ── Cenário 1: Exibe página com dados da vaga corretamente ──────────────────

  test('exibe página com dados da vaga corretamente', async ({ page }) => {
    await mockVacancySuccess(page);

    await page.goto(`/vacantes/${MOCK_VACANCY_ID}`);

    // Case number visível
    await expect(page.locator('text=CASO 226').first()).toBeVisible({ timeout: 15000 });

    // F4 do semáforo: a página pública não mostra selo de estado nenhum (só o aviso de `is_disabled`, nas vagas de baja)
    await expect(page.getByTestId('vacancy-lifecycle-badge')).toHaveCount(0);
    await expect(page.locator('text=Abierta')).toHaveCount(0);

    // Título do card de detalhes com ocupação
    await expect(
      page.locator('text=Acompañantes Terapéuticos').first(),
    ).toBeVisible({ timeout: 5000 });

    // Botão Postularse visível
    await expect(
      page.getByRole('button', { name: /Postularse/i }),
    ).toBeVisible({ timeout: 5000 });

    // Seção de características visível
    await expect(page.locator('text=/Características/i').first()).toBeVisible({ timeout: 5000 });

    // Localização (patient_zone)
    await expect(
      page.locator('text=Buenos Aires, Comuna 10').first(),
    ).toBeVisible({ timeout: 5000 });

    // Seção de horários visível (schedule tem entradas)
    await expect(page.locator('text=/Días y Horarios/i').first()).toBeVisible({ timeout: 5000 });

    // Screenshot: estado carregado completo
    await expect(page).toHaveScreenshot('public-vacancy-loaded.png');
  });

  // ── Cenário 2: Vaga não encontrada ─────────────────────────────────────────

  test('exibe estado "vaga não encontrada" para ID inexistente', async ({ page }) => {
    await mockVacancyNotFound(page);

    await page.goto('/vacantes/nonexistent-id');

    // Mensagem de not found visível
    await expect(
      page.locator('text=/Vacante no encontrada/i').first(),
    ).toBeVisible({ timeout: 15000 });

    // Screenshot: estado de vaga não encontrada
    await expect(page).toHaveScreenshot('public-vacancy-not-found.png');
  });

  // ── Cenário 3: Worker não autenticado → modal aparece ──────────────────────

  test('worker não autenticado clica "Postularse" → modal aparece', async ({ page }) => {
    await mockVacancySuccess(page);

    // Navegar sem auth (não chamar createWorkerAndLogin)
    await page.goto(`/vacantes/${MOCK_VACANCY_ID}`);
    await expect(page.getByRole('button', { name: /Postularse/i })).toBeVisible({
      timeout: 15000,
    });

    // Clicar no botão
    await page.getByRole('button', { name: /Postularse/i }).click();

    // Modal de registro requerido deve aparecer
    await expect(
      page.locator('text=/Registro requerido/i').first(),
    ).toBeVisible({ timeout: 5000 });

    // Botão "Registrarse" visível no modal
    await expect(
      page.getByRole('button', { name: /Registrarse/i }),
    ).toBeVisible({ timeout: 5000 });

    // Screenshot: modal de não autenticado
    await expect(page).toHaveScreenshot('public-vacancy-unauthenticated-modal.png');
  });

  // ── Cenário 4: Clicar "Registrarse" no modal → navega para /register ────────

  test('worker não autenticado clica "Registrarse" no modal → navega para /register', async ({
    page,
  }) => {
    await mockVacancySuccess(page);

    await page.goto(`/vacantes/${MOCK_VACANCY_ID}`);
    await expect(page.getByRole('button', { name: /Postularse/i })).toBeVisible({
      timeout: 15000,
    });

    // Abrir modal
    await page.getByRole('button', { name: /Postularse/i }).click();
    await expect(page.locator('text=/Registro requerido/i').first()).toBeVisible({
      timeout: 5000,
    });

    // Clicar "Registrarse" no modal
    await page.getByRole('button', { name: /Registrarse/i }).click();

    // Deve navegar para /register
    await expect(page).toHaveURL(/\/register/, { timeout: 10000 });
  });

  // ── Cenário 5/7 (REMOVIDOS, spec 118 DF-3): "incompleto → modal → /worker/profile" e "track-channel 500 → fail-closed" dependiam
  // ── do track-channel disparado pelo botão, que deixou de existir; a tela de prescreening trata o cadastro incompleto (F14).

  // ── Cenário 6: Worker autenticado → Postularse leva ao chat de prescreening (sem track-channel, sem aba) ──

  test('worker autenticado clica "Postularse" → navega para /vacantes/:id/prescreening, sem track-channel e sem abrir aba', async ({ page }) => {
    await createWorkerAndLogin(page);
    await mockVacancySuccess(page);

    let trackChannelCalls = 0;
    await page.route('**/api/worker-applications/track-channel', (route) => {
      trackChannelCalls += 1;
      return route.abort();
    });

    await page.route('**/api/workers/me', (route) => {
      if (route.request().url().includes('/documents')) {
        return route.continue();
      }
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: MOCK_WORKER_COMPLETE }),
      });
    });
    await page.route('**/api/workers/me/documents', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: MOCK_DOCS_COMPLETE }),
      }),
    );

    await page.goto(`/vacantes/${MOCK_VACANCY_ID}`);
    const postularse = page.getByRole('button', { name: /Postularse/i });
    await expect(postularse).toBeVisible({ timeout: 15000 });

    const popups: string[] = [];
    page.context().on('page', (p) => popups.push(p.url()));
    await postularse.click();

    await expect(page).toHaveURL(new RegExp(`/vacantes/${MOCK_VACANCY_ID}/prescreening$`), { timeout: 10000 });
    expect(trackChannelCalls, 'o botão não chama track-channel').toBe(0);
    expect(popups, 'nenhuma aba nova (Talentum/WhatsApp)').toEqual([]);
  });
});
