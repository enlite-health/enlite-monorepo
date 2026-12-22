/**
 * Spec 131 T017 — régua visual da home da prestadora (P01–P07), parte COMPORTAMENTO (a screenshot entra na Fase 4).
 * Cada estado é um `test()` independente, com massa sintética própria ("W131 QA <estado>", ids fixos) semeada por `runSQL`.
 * Frontend real + API real + Postgres real: nenhum mock de dado. Único bloqueio de rede: P06 aborta o host externo do ícone
 * (bloqueio de terceiro, não mock de dado). Nenhum clique em ação que envie mensagem; nenhum canal real.
 *
 * Fase 0: estes testes ficam VERMELHOS hoje (pelo defeito de cada linha da matriz em `testes-visuais.md`) e ficam verdes
 * quando os consertos entram. P04 é o controle negativo de F07 (só documentos → Documentos) e passa hoje.
 */
import { test, expect, type Page } from '@playwright/test';
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { runSQL } from '../helpers/patient-detail-a-helper';
import { readTextContrastRatio, scanContrastViolations } from '../helpers/contrast-helper';
import { buildMockToken } from '../helpers/worker-auth-helper';
import { gotoHomeInternally } from '../helpers/home-navigation-helper';
import { seed131, cleanup131, loginWorker131, masks131, expectMaskBudget131, type Seed131 } from './visual-131.helpers';

// ── rótulos: lidos de es.json (resolvendo o aninhamento `$t(...)` que o conserto de F05 introduz) ─────────────────────────
const ES = JSON.parse(
  readFileSync(fileURLToPath(new URL('../../src/infrastructure/i18n/locales/es.json', import.meta.url)), 'utf8'),
) as Record<string, unknown>;
const lookup = (path: string): string => {
  const v = path.split('.').reduce<unknown>((o, k) => (o as Record<string, unknown> | undefined)?.[k], ES);
  if (typeof v !== 'string') throw new Error(`es.json sem a chave ${path}`);
  return v;
};
const resolveLabel = (v: string): string => v.replace(/\$t\(([^),]+)[^)]*\)/g, (_m, k: string) => resolveLabel(lookup(k.trim())));
const homeLabel = (token: string): string => resolveLabel(lookup(`publicVacancy.incompleteModal.fields.${token}`));
const formLabel = (key: string): string => resolveLabel(lookup(`workerRegistration.generalInfo.${key}`));

/** token da SSOT → chave do rótulo no FORMULÁRIO (GeneralInfoFormFields.tsx). `document_number` fica fora: o rótulo do form é literal ("CUIL/CUIT"). */
const FORM_KEY: Record<string, string> = {
  first_name: 'firstName', last_name: 'lastName', sex: 'sex', gender: 'gender', birth_date: 'birthDate', phone: 'phone',
  languages: 'languages', profession: 'profession', knowledge_level: 'knowledgeLevel', title_certificate: 'professionalLicense',
  years_experience: 'yearsExperience', experience_types: 'experienceTypes', preferred_types: 'preferredTypes',
  preferred_age_range: 'preferredAgeRange',
};

// ── massa ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
const idFor = (suffix: number): string => `00000000-0000-4131-8000-00000000${String(suffix).padStart(4, '0')}`;

/** Apaga a prestadora e os satélites que esta massa cria (o `cleanup131` do harness só conhece documentos). */
function purge131(workerId: string): void {
  runSQL(`DELETE FROM worker_service_areas WHERE worker_id = '${workerId}'`);
  runSQL(`DELETE FROM worker_availability WHERE worker_id = '${workerId}'`);
  cleanup131(workerId);
}

interface Shape131 {
  /** colunas/satélites que ficam SEM valor (cada um vira 1 token em `missingFields`). */
  omit?: Array<'knowledge_level' | 'title_certificate' | 'experience_types' | 'preferred_types' | 'preferred_age_range' | 'phone' | 'availability'>;
  area?: 'ok' | 'unlocated' | 'none';
  docs?: 'all' | 'none';
  /** cadastro quase vazio: nada além do e-mail e do auth_uid. */
  empty?: boolean;
}

/** Semeia 1 prestadora sintética no formato pedido (base = `seed131`: dados pessoais + 4 documentos; aqui entra o resto). */
function seedShape131(estado: string, suffix: number, shape: Shape131 = {}): Seed131 {
  const { omit = [], area = 'ok', docs = 'all', empty = false } = shape;
  purge131(idFor(suffix));
  const w = seed131(estado, suffix);
  const n = String(suffix).padStart(4, '0');
  const has = (t: NonNullable<Shape131['omit']>[number]): boolean => !omit.includes(t);

  if (empty) {
    runSQL(
      `UPDATE workers SET first_name_encrypted = NULL, last_name_encrypted = NULL, sex_encrypted = NULL, gender_encrypted = NULL, ` +
        `birth_date_encrypted = NULL, document_number_encrypted = NULL, document_type = NULL, languages_encrypted = NULL, ` +
        `years_experience = NULL, profession = NULL, occupation = NULL WHERE id = '${w.workerId}'`,
    );
    runSQL(`DELETE FROM worker_documents WHERE worker_id = '${w.workerId}'`);
    return w;
  }

  const phone = `+54911${`0000${n}`}`;
  runSQL(
    `UPDATE workers SET ` +
      `phone = ${has('phone') ? `'${phone}'` : 'NULL'}, ` +
      `knowledge_level = ${has('knowledge_level') ? `'INTERMEDIATE'` : 'NULL'}, ` +
      `title_certificate = ${has('title_certificate') ? `'AT_CERT'` : 'NULL'}, ` +
      `experience_types = ${has('experience_types') ? `ARRAY['TEA','MOTORA']::varchar[]` : 'NULL'}, ` +
      `preferred_types = ${has('preferred_types') ? `ARRAY['DOMICILIARY']::varchar[]` : 'NULL'}, ` +
      `preferred_age_range = ${has('preferred_age_range') ? `ARRAY['ADULT']::varchar[]` : 'NULL'} ` +
      `WHERE id = '${w.workerId}'`,
  );
  if (has('phone')) {
    runSQL(
      `UPDATE workers SET phone_verified_normalized = normalize_phone_ar(phone), phone_verified_at = NOW(), ` +
        `phone_verified_method = 'otp_whatsapp_template' WHERE id = '${w.workerId}'`,
    );
  }
  if (area !== 'none') {
    const point = area === 'ok' ? { lat: '-34.6037', lng: '-58.3816' } : { lat: 'NULL', lng: 'NULL' };
    runSQL(
      `INSERT INTO worker_service_areas (worker_id, country, address_line, latitude, longitude, radius_km, created_at, updated_at) ` +
        `VALUES ('${w.workerId}', 'AR', 'Av. Corrientes 1234, CABA', ${point.lat}, ${point.lng}, 20, NOW(), NOW())`,
    );
  }
  if (has('availability')) {
    runSQL(
      `INSERT INTO worker_availability (worker_id, day_of_week, start_time, end_time, timezone, created_at, updated_at) ` +
        `VALUES ('${w.workerId}', 1, '09:00', '17:00', 'America/Argentina/Buenos_Aires', NOW(), NOW())`,
    );
  }
  if (docs === 'none') runSQL(`DELETE FROM worker_documents WHERE worker_id = '${w.workerId}'`);
  return w;
}

/** A SSOT do banco para a prestadora: é a lista que a tela mostra, e a massa precisa provar que é a esperada. */
const missingInDb = (workerId: string): string[] =>
  JSON.parse(runSQL(`SELECT fn_worker_missing_fields('${workerId}'::uuid)::text`)) as string[];

/** A rota de vagas por raio do app responde 403 no helper de login; aqui ela vai à API real com o token mock (sem corpo fabricado). */
async function passThroughJobs(page: Page, w: Seed131): Promise<void> {
  await page.route('**/api/workers/me/jobs**', (route) =>
    route.continue({ headers: { ...route.request().headers(), authorization: `Bearer ${buildMockToken(w.authUid, w.email)}` } }),
  );
}

/** Entrada por "/" (documento carregado em `/`): espera o destino final — home (cartão) ou documentos (slots) — e a rede quieta. */
async function enterByRoot(page: Page): Promise<void> {
  await page.goto('/');
  await page.getByTestId('pending-tasks-card').or(page.locator('[data-testid^="doc-slot-"]')).first().waitFor({ timeout: 30_000 });
  await page.waitForLoadState('networkidle');
}

/** Guarda o `missingFields` que `GET /api/workers/me` entregou ao app (é a lista que a home renderiza: o token grosso `worker_documents` já vem expandido em `doc_*`). */
function captureMissingFields(page: Page): { latest: () => string[] | null } {
  let latest: string[] | null = null;
  page.on('response', async (res) => {
    if (res.request().method() !== 'GET' || !/\/api\/workers\/me(\?.*)?$/.test(res.url())) return;
    const body = (await res.json().catch(() => null)) as { data?: { missingFields?: string[] } } | null;
    if (Array.isArray(body?.data?.missingFields)) latest = body.data.missingFields;
  });
  return { latest: () => latest };
}

const isDocToken = (t: string): boolean => t === 'worker_documents' || t.startsWith('doc_');

const bottomNav = (page: Page) =>
  page.locator('nav:visible').filter({ has: page.locator('a[href="/worker/profile"]') }).first();

const created: string[] = [];
test.afterEach(() => {
  while (created.length) purge131(created.pop() as string);
});
const track = (w: Seed131): Seed131 => {
  created.push(w.workerId);
  return w;
};

test.describe('Spec 131 — home da prestadora (390×844)', () => {
  test.setTimeout(120_000);

  test('P01 — home · falta 1 campo: botão leva ao campo, alvos ≥ 44 px, contraste ≥ 7:1, item sem red-*', async ({ page }) => {
    const w = track(seedShape131('p01 falta 1 campo', 1701, { omit: ['knowledge_level'] }));
    expect(missingInDb(w.workerId)).toEqual(['knowledge_level']); // controle: a massa é "falta 1 campo"

    await loginWorker131(page, w);
    await gotoHomeInternally(page);

    const card = page.getByTestId('pending-tasks-card');
    await expect(card).toBeVisible({ timeout: 30_000 });
    const rows = card.getByTestId('pending-task-row');
    expect(await rows.count()).toBeGreaterThanOrEqual(1); // controle positivo: a medição enxerga o item pendente

    // F08 — todo alvo tocável do cartão de pendências e dos itens de campo mede ≥ 44×44 (hoje: 23, 28, 32 px)
    const targets = [
      ...(await card.getByRole('button').all()),
      ...(await page.locator('[data-testid^="missing-field-"]').all()),
    ];
    expect(targets.length).toBeGreaterThanOrEqual(1);
    const small: string[] = [];
    for (const t of targets) {
      const box = await t.boundingBox();
      if (!box || box.width < 44 || box.height < 44) {
        small.push(`${(await t.getAttribute('data-testid')) ?? (await t.getAttribute('aria-label')) ?? 'alvo'}: ${Math.round(box?.width ?? 0)}x${Math.round(box?.height ?? 0)}`);
      }
    }
    expect.soft(small, 'F08: alvos abaixo de 44x44').toEqual([]);

    // F09 — contraste ≥ 7:1 (AAA): aba inativa da barra inferior (hoje 1,15) e texto dos itens de campo (hoje 4,62)
    const inactiveTab = bottomNav(page).locator('a[href="/worker/profile"] span').last();
    const tabRatio = await readTextContrastRatio(inactiveTab);
    expect.soft(tabRatio, 'F09: contraste da aba inativa').toBeGreaterThanOrEqual(7);
    const lowItems: string[] = [];
    for (const item of await page.locator('[data-testid^="missing-field-"]').all()) {
      for (const v of await scanContrastViolations(item, 7)) lowItems.push(`${v.text}: ${v.ratio.toFixed(2)}`);
    }
    expect.soft(lowItems, 'F09: texto de item abaixo de 7:1').toEqual([]);

    // F10 — item pendente neutro (nenhuma classe red-*) e com a seta sempre visível (hoje opacity-0 fora do hover)
    const redClasses = await page
      .locator('[data-testid="pending-tasks-card"], [data-testid="complete-profile-notice"]')
      .evaluateAll((roots) =>
        roots.flatMap((root) =>
          [root, ...Array.from(root.querySelectorAll('*'))].flatMap((el) =>
            (el.getAttribute('class') ?? '').split(/\s+/).filter((c) => /(^|[:-])red-\d/.test(c)),
          ),
        ),
      );
    expect.soft(redClasses, 'F10: classes red-* nos itens pendentes').toEqual([]);
    const arrows = page.locator('[data-testid^="missing-field-"] svg.lucide-chevron-right');
    expect.soft(await arrows.count(), 'F10: cada item tem a seta').toBeGreaterThanOrEqual(1);
    const hiddenArrows = await arrows.evaluateAll((els) => els.filter((el) => parseFloat(getComputedStyle(el).opacity) < 0.99).length);
    expect.soft(hiddenArrows, 'F10: setas com opacity < 1 fora do hover').toBe(0);

    await expectMaskBudget131(page, 'P01');
    await expect(page).toHaveScreenshot('p01.png', { animations: 'disabled', mask: masks131(page) });
    // F04 — o botão principal leva à aba E ao campo (hoje: só `?tab=general`)
    await card.getByRole('button', { name: /Completar/i }).first().click();
    await page.waitForURL(/\/worker\/profile/, { timeout: 15_000 });
    const url = new URL(page.url());
    expect(url.pathname + url.search).toBe('/worker/profile?tab=general&focus=knowledgeLevel');
  });

  test('P02 — home · cadastro quase vazio: cada token 1×, título = nº de linhas, altura < 1200, rótulo = do formulário', async ({ page }) => {
    const w = track(seedShape131('p02 quase vazio', 1702, { empty: true }));
    const me = captureMissingFields(page);

    await loginWorker131(page, w);
    await gotoHomeInternally(page);
    const tokens = me.latest() ?? [];
    expect(tokens, 'controle: o app recebeu os 21 tokens do modo padrão (cadastro quase vazio)').toHaveLength(21);

    const card = page.getByTestId('pending-tasks-card');
    await expect(card).toBeVisible({ timeout: 30_000 });
    const main = page.locator('main');

    // F06 + F05 — cada token aparece 1× na home, com o rótulo do formulário (quando o form tem rótulo próprio)
    const problems: string[] = [];
    for (const token of tokens) {
      const expected = FORM_KEY[token] ? formLabel(FORM_KEY[token]) : token === 'document_number' ? null : homeLabel(token);
      if (expected === null) continue;
      const count = await main.getByText(expected, { exact: true }).count();
      if (count !== 1) problems.push(`${token} ("${expected}"): ${count}x`);
    }
    expect.soft(problems, 'F05/F06: token ausente, repetido ou com rótulo diferente do formulário').toEqual([]);

    // F06 — o título conta as linhas renderizadas
    const rowCount = await card.getByTestId('pending-task-row').count();
    const titleCount = Number((await card.getByRole('heading', { level: 2 }).first().textContent())?.match(/\d+/)?.[0]);
    expect.soft(rowCount, 'F06: de 3 a 7 linhas').toBeGreaterThanOrEqual(3);
    expect.soft(titleCount, 'F06: título = nº de linhas').toBe(rowCount);

    // F06 — a home cabe em < 1200 px de rolagem (hoje ~1780)
    const scrollHeight = await main.evaluate((el) => el.scrollHeight);
    expect.soft(scrollHeight, 'F06: scrollHeight da home').toBeLessThan(1200);
    await expectMaskBudget131(page, 'P02');
    await expect(page).toHaveScreenshot('p02.png', { animations: 'disabled', mask: masks131(page) });
  });

  test('P03 — entrada por "/" · faltam dados + documentos: cai na home', async ({ page }) => {
    const w = track(seedShape131('p03 dados e documentos', 1703, { docs: 'none', omit: ['knowledge_level', 'phone'] }));
    const tokens = missingInDb(w.workerId);
    expect(tokens.some(isDocToken)).toBe(true); // controle: faltam documentos...
    expect(tokens.some((t) => !isDocToken(t))).toBe(true); // ...e dados

    await loginWorker131(page, w);
    await enterByRoot(page);

    const url = new URL(page.url());
    expect(url.pathname + url.search, 'F07: pendência mista não pode desviar para Documentos').toBe('/');
    await expectMaskBudget131(page, 'P03');
    await expect(page).toHaveScreenshot('p03.png', { animations: 'disabled', mask: masks131(page) });
  });

  test('P04 — entrada por "/" · só documentos: vai a Documentos (controle negativo de F07)', async ({ page }) => {
    const w = track(seedShape131('p04 so documentos', 1704, { docs: 'none' }));
    const tokens = missingInDb(w.workerId);
    expect(tokens.length).toBeGreaterThanOrEqual(1);
    expect(tokens.every(isDocToken)).toBe(true); // controle: SÓ documentos

    await loginWorker131(page, w);
    await enterByRoot(page);

    const url = new URL(page.url());
    expect(url.pathname + url.search).toBe('/worker/profile?tab=documents');
    await expectMaskBudget131(page, 'P04');
    await expect(page).toHaveScreenshot('p04.png', { animations: 'disabled', mask: masks131(page) });
  });

  test('P05 — home · completa, voltando do resumo, 0 vagas: sem toast velho, "registro completo" 1×, só radius-empty', async ({ page }) => {
    const w = track(seedShape131('p05 completa', 1705));
    expect(missingInDb(w.workerId)).toEqual([]); // controle: cadastro completo na SSOT

    await loginWorker131(page, w);
    await passThroughJobs(page, w);
    await page.goto('/worker/profile?tab=general', { waitUntil: 'networkidle' });

    // grava de verdade pela tela (autosave no blur) para nascer o toast de sucesso
    const field = page.locator('#professionalLicense');
    await expect(field).toBeVisible({ timeout: 30_000 });
    await field.click();
    await page.keyboard.type('W131');
    await page.keyboard.press('Tab');
    await expect(page.getByTestId('toast-success')).toBeVisible({ timeout: 15_000 });
    const toastSeenAt = Date.now();

    // até o resumo "completo" e de volta à home, antes dos 3 s de vida do toast
    for (let i = 0; i < 3; i += 1) await page.getByTestId('wizard-next').click();
    await page.getByTestId('wizard-finish').click();
    await page.getByTestId('summary-view-vacancies').click();
    await page.waitForURL((u) => u.pathname === '/', { timeout: 15_000 });

    // F20 — contagem SEM retry: o toast velho ainda não expirou, então a home não pode tê-lo
    const elapsed = Date.now() - toastSeenAt;
    expect(elapsed, 'o roteiro precisa chegar à home antes dos 3 s do toast (senão a prova é vazia)').toBeLessThan(2800);
    expect.soft(await page.getByTestId('toast-success').count(), 'F20: toast de gravação atravessou a navegação').toBe(0);

    // F23 — zero vagas é dito uma vez só
    await expect(page.getByTestId('radius-empty')).toBeVisible({ timeout: 30_000 });
    expect.soft(await page.getByTestId('radius-count').count(), 'F23: linha "0 vacantes" repetida').toBe(0);

    // F20 — a confirmação de registro completo aparece 1× ao voltar do resumo
    const allDone = lookup('profile.summary.allDone');
    await expect.soft(page.getByText(allDone, { exact: true }), 'F20: confirmação "registro completo"').toHaveCount(1, { timeout: 5_000 });

    await expectMaskBudget131(page, 'P05');
    await expect(page).toHaveScreenshot('p05.png', { animations: 'disabled', mask: masks131(page) });
  });

  test('P06 — home · host externo bloqueado: o ícone Home é svg visível', async ({ page }) => {
    const w = track(seedShape131('p06 host bloqueado', 1706, { omit: ['knowledge_level'] }));
    await page.context().route('https://c.animaapp.com/**', (route) => route.abort());

    await loginWorker131(page, w);
    await gotoHomeInternally(page);
    await expect(page.getByTestId('pending-tasks-card')).toBeVisible({ timeout: 30_000 });

    const homeLink = bottomNav(page).locator('a[href="/"]');
    await expect(homeLink).toBeVisible();
    await expect(homeLink.locator('svg'), 'F22: o ícone Home depende de host de terceiro (img)').toBeVisible({ timeout: 5_000 });

    await expectMaskBudget131(page, 'P06');
    await expect(page).toHaveScreenshot('p06.png', { animations: 'disabled', mask: masks131(page) });
  });

  test('P07 — home · endereço sem ponto: item "Dirección sin ubicar"', async ({ page }) => {
    const w = track(seedShape131('p07 endereco sem ponto', 1707, { area: 'unlocated' }));
    // controle: há linha de endereço e raio, mas o ponto (location, gerada de lat/lng) é nulo
    expect(
      runSQL(
        `SELECT count(*) FROM worker_service_areas WHERE worker_id = '${w.workerId}' AND address_line IS NOT NULL AND radius_km IS NOT NULL AND location IS NULL`,
      ),
    ).toBe('1');
    expect(missingInDb(w.workerId).length).toBe(1);

    await loginWorker131(page, w);
    await gotoHomeInternally(page);
    await expect(page.getByTestId('pending-tasks-card')).toBeVisible({ timeout: 30_000 });

    await expect(
      page.locator('main').getByText('Dirección sin ubicar', { exact: true }),
      'BO-03 (lado app): endereço sem ponto tem rótulo próprio',
    ).toBeVisible({ timeout: 5_000 });

    await expectMaskBudget131(page, 'P07');
    await expect(page).toHaveScreenshot('p07.png', { animations: 'disabled', mask: masks131(page) });
  });
});
