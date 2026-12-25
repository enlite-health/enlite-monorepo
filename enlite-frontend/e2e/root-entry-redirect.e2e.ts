/**
 * root-entry-redirect.e2e.ts — spec 120: o lembrete do WhatsApp manda `https://app.enlite.health` (sem barra).
 * Quando a raiz é a ENTRADA (carga do documento: link, endereço digitado, recarregar), a prestadora logada vai para
 *   1. documento pendente → /worker/profile?tab=documents
 *   2. senão, questionário aberto → /vacantes/<jobPostingId>/prescreening
 *   3. senão, home.
 * Voltar a `/` por navegação interna (logo/menu) abre a home normal. Raiz COM e SEM barra se comportam igual
 * (o navegador normaliza o caminho para `/`; a prova é visitar as duas).
 *
 * API mockada via page.route() — não requer Docker stack. Usa o storageState gerado pelo auth.setup.ts.
 * A referência do `toHaveScreenshot` é gitignorada (`e2e/**-snapshots/`) e gerada por ambiente (--update-snapshots).
 */
import { test, expect, Page } from '@playwright/test';

test.use({ storageState: 'e2e/.auth/profile-worker.json' });

const JOB_ID = '3f2c1a9e-5b7d-4c8e-9a1b-2d3e4f5a6b7c';
const SNAP = { fullPage: true, animations: 'disabled', maxDiffPixels: 50 } as const;

const worker = (missingFields: string[]) => ({
  id: 'test-worker-id', authUid: 'test-uid', email: 'test@enlite-test.com', currentStep: 1, status: 'pending',
  registrationCompleted: false, country: 'AR', timezone: 'America/Argentina/Buenos_Aires',
  createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z', missingFields,
});
const json = (body: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });

async function mockApis(page: Page, opts: { missingFields: string[]; openJobPostingId: string | null }): Promise<void> {
  // Registrado primeiro = menor prioridade: qualquer outra rota de worker responde "completo", sem tocar a rede.
  await page.route('**/api/workers/**', (route) => route.fulfill(json({ success: true, data: { missingFields: [] } })));
  await page.route('**/api/workers/me/documents**', (route) => route.fulfill(json({ success: true, data: {
    resumeCvUrl: null, identityDocumentUrl: null, criminalRecordUrl: null, professionalRegistrationUrl: null, liabilityInsuranceUrl: null } })));
  await page.route('**/api/workers/me/availability**', (route) => route.fulfill(json({ success: true, data: [] })));
  await page.route('**/api/workers/me', (route) => route.request().method() === 'GET'
    ? route.fulfill(json({ success: true, data: worker(opts.missingFields) })) : route.continue());
  await page.route('**/api/workers/me/prescreening/open', (route) => route.fulfill(json({ jobPostingId: opts.openJobPostingId })));
  // Destino do questionário: o serviço fora do ar dá uma tela de erro estável (o que se prova aqui é o DESTINO, não o chat).
  await page.route('**/v1/sessions**', (route) => route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ code: 'UPSTREAM_UNAVAILABLE' }) }));
}

/** Navegação INTERNA: o router recebe o popstate como qualquer clique; o documento NÃO é recarregado. */
async function navegarInternamenteParaRaiz(page: Page): Promise<void> {
  await page.evaluate(() => {
    window.history.pushState({}, '', '/');
    window.dispatchEvent(new PopStateEvent('popstate'));
  });
}

test.describe('raiz como ENTRADA (carga do documento)', () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
  });

  // '' → baseURL SEM barra final (https://app.enlite.health); '/' → COM barra. Mesmo destino.
  for (const [rotulo, caminho] of [['sem barra final', ''], ['com barra final', '/']] as const) {
    test(`documento pendente (${rotulo}) → /worker/profile?tab=documents`, async ({ page }) => {
      await mockApis(page, { missingFields: ['phone', 'doc_identity_document'], openJobPostingId: JOB_ID });
      await page.goto(caminho);
      await expect(page).toHaveURL(/\/worker\/profile\?tab=documents$/);
      await page.waitForLoadState('networkidle');
      await expect(page).toHaveScreenshot(`entrada-raiz-documentos-${rotulo.replace(/ /g, '-')}.png`, SNAP);
    });

    test(`sem documento pendente e com questionário aberto (${rotulo}) → /vacantes/<id>/prescreening`, async ({ page }) => {
      await mockApis(page, { missingFields: [], openJobPostingId: JOB_ID });
      await page.goto(caminho);
      await expect(page).toHaveURL(new RegExp(`/vacantes/${JOB_ID}/prescreening$`));
      await page.waitForLoadState('networkidle');
      await expect(page).toHaveScreenshot(`entrada-raiz-questionario-${rotulo.replace(/ /g, '-')}.png`, SNAP);
    });

    test(`nada pendente (${rotulo}) → fica na home`, async ({ page }) => {
      await mockApis(page, { missingFields: [], openJobPostingId: null });
      const consultou = page.waitForResponse('**/api/workers/me/prescreening/open');
      await page.goto(caminho);
      await consultou;
      await expect(page.getByTestId('root-entry-checking')).toHaveCount(0);
      await expect(page).toHaveURL(/^[^?]*\/$/);
    });
  }
});

test.describe('raiz como navegação INTERNA', () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
  });

  test('voltar a `/` pelo app (sem recarregar) abre a home mesmo com documento pendente', async ({ page }) => {
    await mockApis(page, { missingFields: ['phone', 'doc_identity_document'], openJobPostingId: JOB_ID });
    await page.goto('/worker/profile?tab=documents'); // a carga do documento NÃO é a raiz
    await navegarInternamenteParaRaiz(page);
    await expect(page.getByTestId('pending-tasks-card')).toBeVisible();
    await expect(page).toHaveURL(/^[^?]*\/$/);
    await expect(page.getByTestId('pending-tasks-card')).toHaveScreenshot('home-interna-com-pendencia.png', { animations: 'disabled', maxDiffPixels: 50 });
  });

  test('entrou pela raiz, foi aos documentos e voltou a `/` pelo app: home, não documentos de novo', async ({ page }) => {
    await mockApis(page, { missingFields: ['phone', 'doc_identity_document'], openJobPostingId: JOB_ID });
    await page.goto('/');
    await expect(page).toHaveURL(/\/worker\/profile\?tab=documents$/);
    await navegarInternamenteParaRaiz(page);
    await expect(page.getByTestId('pending-tasks-card')).toBeVisible();
    await expect(page).toHaveURL(/^[^?]*\/$/);
  });
});
