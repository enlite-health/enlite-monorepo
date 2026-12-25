/**
 * Spec 131 T019 — visual rule for the provider address tab, completion summary and documents (P14–P18), BEHAVIOR + PIXEL part
 * (`toHaveScreenshot` after the behavior assertions; amd64 `*-linux.png` baselines, T404). Each state is an independent `test()` with its own synthetic data ("W131 QA <state>",
 * fixed ids) seeded by `runSQL`. Real frontend + real API + real Postgres: no data mock.
 * Only third-party blocks: Google Maps host aborted (P14/P15, so the real widget never loads and nothing billed is called) and the
 * opaque storage PUT of the backend's mock-GCS mode fulfilled (P18, same stub as `worker-realreg-auth-helper`). No channel is touched.
 *
 * Phase 0: P14, P15, P16 and P17 are RED today, each by the defect of its row in `testes-visuais.md`, and go green when the fixes
 * land. P18 is the admitted green (M13): F16 only reproduces with `''` in the document column, whose red proof is T002.
 */
import { test, expect, type Page } from '@playwright/test';
import { fileURLToPath } from 'url';
import { runSQL } from '../helpers/patient-detail-a-helper';
import { gotoHomeInternally } from '../helpers/home-navigation-helper';
import { buildMockToken } from '../helpers/worker-auth-helper';
import { seed131, cleanup131, loginWorker131, masks131, expectMaskBudget131, type Seed131 } from './visual-131.helpers';

const SAMPLE_PDF = fileURLToPath(new URL('../fixtures/sample.pdf', import.meta.url));

const idFor = (suffix: number): string => `00000000-0000-4131-8000-00000000${String(suffix).padStart(4, '0')}`;

function purge131(workerId: string): void {
  runSQL(`DELETE FROM worker_service_areas WHERE worker_id = '${workerId}'`);
  runSQL(`DELETE FROM worker_availability WHERE worker_id = '${workerId}'`);
  cleanup131(workerId);
}

interface Shape131 {
  /** columns left WITHOUT value (each becomes 1 token in `missingFields`). */
  omit?: Array<'knowledge_level' | 'title_certificate'>;
  area?: 'ok' | 'none';
  docs?: 'all' | 'none';
}

/** 1 synthetic provider with the registration complete except what `shape` removes. Base = `seed131` (personal data + 4 documents). */
function seedState131(estado: string, suffix: number, shape: Shape131 = {}): Seed131 {
  const { omit = [], area = 'ok', docs = 'all' } = shape;
  purge131(idFor(suffix));
  const w = seed131(estado, suffix);
  const has = (c: NonNullable<Shape131['omit']>[number]): boolean => !omit.includes(c);
  runSQL(
    `UPDATE workers SET phone = '+54911${String(suffix).padStart(4, '0')}0000', ` +
      `knowledge_level = ${has('knowledge_level') ? `'BACHELOR'` : 'NULL'}, ` +
      `title_certificate = ${has('title_certificate') ? `'AT_CERT'` : 'NULL'}, ` +
      `experience_types = ARRAY['adicciones','psicosis']::varchar[], preferred_types = ARRAY['adicciones']::varchar[], ` +
      `preferred_age_range = ARRAY['adults']::varchar[], phone_verified_normalized = normalize_phone_ar('+54911${String(suffix).padStart(4, '0')}0000'), ` +
      `phone_verified_at = NOW(), phone_verified_method = 'otp_whatsapp_template' WHERE id = '${w.workerId}'`,
  );
  if (area === 'ok') {
    runSQL(
      `INSERT INTO worker_service_areas (worker_id, country, address_line, latitude, longitude, radius_km, created_at, updated_at) ` +
        `VALUES ('${w.workerId}', 'AR', 'Av. Corrientes 1234, CABA', -34.6037, -58.3816, 20, NOW(), NOW())`,
    );
  }
  runSQL(
    `INSERT INTO worker_availability (worker_id, day_of_week, start_time, end_time, timezone, created_at, updated_at) ` +
      `VALUES ('${w.workerId}', 1, '09:00', '17:00', 'America/Argentina/Buenos_Aires', NOW(), NOW())`,
  );
  if (docs === 'none') runSQL(`DELETE FROM worker_documents WHERE worker_id = '${w.workerId}'`);
  return w;
}

/** The SSOT of the database for the provider: the list the screens must agree with. */
const missingInDb = (workerId: string): string[] =>
  JSON.parse(runSQL(`SELECT fn_worker_missing_fields('${workerId}'::uuid)::text`)) as string[];

const created: string[] = [];
test.afterEach(() => {
  while (created.length) purge131(created.pop() as string);
});
const track = (w: Seed131): Seed131 => {
  created.push(w.workerId);
  return w;
};

/** Third-party block (not a data mock): the real Google Maps JS is never loaded, nothing billed is called. */
async function blockGoogleMaps(page: Page): Promise<void> {
  await page.context().route(/(maps|places)\.googleapis\.com|maps\.gstatic\.com/, (r) => r.abort());
}

/** Counts the PUTs to the service-area endpoint (a counter, not a mock: the request still goes to the real API). */
function countServiceAreaPuts(page: Page): { n: () => number } {
  let n = 0;
  page.on('request', (r) => {
    if (r.method() === 'PUT' && /\/service-area(\?|$)/.test(r.url())) n++;
  });
  return { n: () => n };
}

async function openAddress(page: Page): Promise<void> {
  await page.goto('/worker/profile?tab=address', { waitUntil: 'networkidle', timeout: 30_000 });
  await expect(page.getByTestId('address-autocomplete-input')).toBeVisible({ timeout: 20_000 });
}

/** Opens the completion summary the way the person does: documents tab (the last one) → "Finalizar". */
async function openSummary(page: Page): Promise<void> {
  await page.goto('/worker/profile?tab=documents', { waitUntil: 'networkidle', timeout: 30_000 });
  await page.getByTestId('wizard-finish').click({ timeout: 20_000 });
  await expect(page.getByTestId('profile-completion-summary')).toBeVisible({ timeout: 15_000 });
}

test.describe('Spec 131 — dirección, resumen y documentos de la prestadora (390×844)', () => {
  test.setTimeout(120_000);

  test('P14 — dirección · endereço sem sugestão: erro "Elegí una de las sugerencias", 0 PUT, placeholder "Piso/Depto/etc"', async ({ page }) => {
    const w = track(seedState131('p14 sin sugerencia', 1714, { area: 'none' }));
    await blockGoogleMaps(page);
    const puts = countServiceAreaPuts(page);
    await loginWorker131(page, w);
    await openAddress(page);

    // matches the placeholder before and after the F18 fix, so the exact-text assertion below is the one that fails
    const complement = page.getByPlaceholder(/^(Apto\/Bloco|Piso\/Depto)\/etc$/);
    await expect(complement, 'control: the complement field exists').toBeVisible();

    // F18 — Spanish placeholder (today: "Apto/Bloco/etc")
    expect.soft(await complement.getAttribute('placeholder'), 'F18: placeholder del complemento').toBe('Piso/Depto/etc');

    // Typed like a person (never `fill`), then leaves the field without choosing any suggestion.
    const input = page.getByTestId('address-autocomplete-input');
    await input.click();
    await page.keyboard.type('Calle Inventada 123', { delay: 40 });
    await page.keyboard.press('Tab');
    await page.waitForTimeout(2_000); // > the 500 ms autosave debounce: today the PUT leaves in this window

    // F03 — the error is shown, nothing is saved, no success toast
    await expect.soft(page.getByText('Elegí una de las sugerencias'), 'F03: error de sugerencia').toBeVisible({ timeout: 3_000 });
    expect.soft(puts.n(), 'F03: PUT /service-area enviados sin sugerencia elegida').toBe(0);
    expect.soft(await page.getByTestId('toast-success').count(), 'F03: toast "guardada con éxito"').toBe(0);
    expect.soft(Number(runSQL(`SELECT count(*) FROM worker_service_areas WHERE worker_id = '${w.workerId}'`)), 'F03: filas gravadas').toBe(0);

    await expectMaskBudget131(page, 'P14');
    await expect(page).toHaveScreenshot('p14.png', { animations: 'disabled', mask: masks131(page) });
  });

  test('P15 — dirección · seletor de raio: rótulos sem interseção e alvos ≥ 44 px', async ({ page }) => {
    const w = track(seedState131('p15 selector de radio', 1715));
    await blockGoogleMaps(page);
    await loginWorker131(page, w);
    await openAddress(page);

    const labels = page.getByRole('button', { name: /^(5|10|20|50)\s?km$/ });
    expect(await labels.count(), 'control: the 4 radius labels are measured').toBe(4);
    const boxes: Array<{ name: string; x: number; y: number; width: number; height: number }> = [];
    for (const l of await labels.all()) {
      const b = await l.boundingBox();
      expect(b, 'control: each label has a box').not.toBeNull();
      boxes.push({ name: (await l.innerText()).trim(), ...(b as { x: number; y: number; width: number; height: number }) });
    }

    // F19 — no pair of labels intersects (today 5km × 10km overlap)
    const overlaps: string[] = [];
    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i];
        const b = boxes[j];
        const intersects = a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
        if (intersects) overlaps.push(`${a.name} x ${b.name}`);
      }
    }
    expect.soft(overlaps, 'F19: rótulos que se intersectam').toEqual([]);

    // F08 — every touch target ≥ 44×44 (today ~23 px high)
    const small = boxes.filter((b) => b.width < 44 || b.height < 44).map((b) => `${b.name}: ${Math.round(b.width)}x${Math.round(b.height)}`);
    expect.soft(small, 'F08: alvos del selector abaixo de 44x44').toEqual([]);

    await labels.first().scrollIntoViewIfNeeded(); // the photo shows the radius selector, not the top of the tab
    await expectMaskBudget131(page, 'P15');
    await expect(page).toHaveScreenshot('p15.png', { animations: 'disabled', mask: masks131(page) });
  });

  test('P16 — resumo · incompleto: "Te faltan N" = home, role=dialog, Esc fecha, alvos ≥ 44 e itens neutros', async ({ page }) => {
    const w = track(seedState131('p16 resumen incompleto', 1716, { omit: ['knowledge_level', 'title_certificate'] }));
    expect(missingInDb(w.workerId).sort(), 'control: the data is "2 fields missing"').toEqual(['knowledge_level', 'title_certificate']);
    await loginWorker131(page, w);

    // The N the home shows (read from the screen)
    await gotoHomeInternally(page);
    const homeTitle = await page.getByTestId('pending-tasks-card').getByRole('heading', { level: 2 }).innerText({ timeout: 30_000 });
    const homeN = Number(/(\d+)/.exec(homeTitle)?.[1]);
    expect(homeN, `control: N read from the home title ("${homeTitle}")`).toBeGreaterThanOrEqual(1);

    await openSummary(page);
    const summary = page.getByTestId('profile-completion-summary');
    await expect(page.getByTestId('summary-pending'), 'control: the pending branch is shown').toBeVisible();

    // F14 — same model as the home: "Te faltan N pasos", no percentage
    await expect.soft(summary.getByText(new RegExp(`Te faltan? ${homeN} pasos?`)), `F14: "Te falta(n) ${homeN} paso(s)" como en la home`).toBeVisible({ timeout: 3_000 });
    expect.soft(await summary.getByText(/\d+\s?%/).count(), 'F14: porcentaje en el resumen').toBe(0);

    // F15 — accessible dialog
    await expect.soft(page.getByRole('dialog'), 'F15: role=dialog').toBeVisible({ timeout: 3_000 });

    // F08 — touch targets ≥ 44×44 (today: close button 28 px, missing-field items 23 px)
    const small: string[] = [];
    for (const t of [...(await summary.getByTestId('summary-close').all()), ...(await summary.locator('[data-testid^="missing-field-"]').all())]) {
      const b = await t.boundingBox();
      if (!b || b.width < 44 || b.height < 44) small.push(`${(await t.getAttribute('data-testid')) ?? 'target'}: ${Math.round(b?.width ?? 0)}x${Math.round(b?.height ?? 0)}`);
    }
    expect.soft(small, 'F08: alvos del resumen abaixo de 44x44').toEqual([]);

    // F10 — pending items neutral (no red-*) with the arrow always visible
    const items = summary.locator('[data-testid^="missing-field-"]');
    expect(await items.count(), 'control: the list has items to measure').toBeGreaterThanOrEqual(1);
    const redClasses = await items.evaluateAll((els) =>
      els.flatMap((root) =>
        [root, ...Array.from(root.querySelectorAll('*'))].flatMap((el) => (el.getAttribute('class') ?? '').split(/\s+/).filter((c) => /(^|[:-])red-\d/.test(c))),
      ),
    );
    expect.soft(redClasses, 'F10: clases red-* en los items del resumen').toEqual([]);
    const hiddenArrows = await summary
      .locator('[data-testid^="missing-field-"] svg.lucide-chevron-right')
      .evaluateAll((els) => els.filter((el) => parseFloat(getComputedStyle(el).opacity) < 0.99).length);
    expect.soft(hiddenArrows, 'F10: flechas con opacity < 1 fuera del hover').toBe(0);

    await expectMaskBudget131(page, 'P16');
    await expect(page).toHaveScreenshot('p16.png', { animations: 'disabled', mask: masks131(page) });

    // F15 — Esc closes (a person pressing the key; nothing is focused on purpose)
    await page.keyboard.press('Escape');
    await expect.soft(summary, 'F15: Esc cierra el resumen').toBeHidden({ timeout: 3_000 });
  });

  test('P17 — resumo · completo: "Seguir editando" presente', async ({ page }) => {
    const w = track(seedState131('p17 resumen completo', 1717));
    expect(missingInDb(w.workerId), 'control: the data is "complete"').toEqual([]);
    await loginWorker131(page, w);

    await openSummary(page);
    await expect(page.getByTestId('summary-complete'), 'control: the complete branch is shown').toBeVisible({ timeout: 15_000 });

    // F15 — the button exists in both states (today only in the pending branch)
    await expect.soft(page.getByTestId('summary-keep-editing'), 'F15: "Seguir editando" en el estado completo').toBeVisible({ timeout: 3_000 });

    await expectMaskBudget131(page, 'P17');
    await expect(page).toHaveScreenshot('p17.png', { animations: 'disabled', mask: masks131(page) });
  });

  test('P18 — documentos · após upload real pela tela: resumo completo e aba "Ya subiste todos…" (verde admitido, M13)', async ({ page }) => {
    const w = track(seedState131('p18 docs subidos', 1718, { docs: 'none' }));
    expect(missingInDb(w.workerId).every((t) => t === 'worker_documents' || t.startsWith('doc_')), 'control: only documents are missing').toBe(true);
    await loginWorker131(page, w);
    // `loginAsWorker` stubs `/api/workers/me/documents*` with `data: null`; this test needs the REAL documents API (newest route wins).
    await page.route('**/api/workers/me/documents**', (route) =>
      route.continue({ headers: { ...route.request().headers(), authorization: `Bearer ${buildMockToken(w.authUid, w.email)}` } }),
    );
    // Opaque storage PUT: the backend (mock-GCS mode) hands out a localhost URL with no real route; `documents/save` still hits the real API.
    await page.context().route('**/mock-gcs-upload**', (r) => r.fulfill({ status: 200, contentType: 'text/plain', body: 'ok' }));

    await page.goto('/worker/profile?tab=documents', { waitUntil: 'networkidle', timeout: 30_000 });
    await expect(page.getByTestId('at-required-notice'), 'control: the tab asks for documents before the upload').toBeVisible({ timeout: 20_000 });

    // Real upload through the screen: one synthetic PDF per required slot, each one confirmed by the real `documents/save`.
    for (const docType of ['resume_cv', 'identity_document', 'criminal_record', 'at_certificate']) {
      const saved = page.waitForResponse((r) => r.url().includes('/api/workers/me/documents/save') && r.request().method() === 'POST', { timeout: 30_000 });
      await page.getByTestId(`doc-slot-${docType}`).locator('input[type="file"]').setInputFiles(SAMPLE_PDF);
      expect((await saved).status(), `control: documents/save(${docType})`).toBeLessThan(400);
    }

    // F16 — the tab and the summary agree: nothing left to upload and "complete"
    await expect(page.getByTestId('at-required-done')).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText(/Ya subiste todos los documentos/)).toBeVisible();
    expect(missingInDb(w.workerId), 'the database also says complete').toEqual([]);
    await page.getByTestId('at-required-done').scrollIntoViewIfNeeded(); // the photo shows the tab's "all uploaded" notice
    await expectMaskBudget131(page, 'P18');
    await expect(page).toHaveScreenshot('p18.png', { animations: 'disabled', mask: masks131(page) });
    await page.getByTestId('wizard-finish').click();
    await expect(page.getByTestId('summary-complete')).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId('at-required-notice'), 'the tab does not ask for any document under a "complete" summary').toHaveCount(0);
  });
});
