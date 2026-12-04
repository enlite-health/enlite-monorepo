/**
 * group-simulation-enquadres-113.integration.e2e.ts @integration — spec 113 (planejamento semanal de enquadres), A4 e A6.
 *
 * E2E DE TELA, sem mock de resposta: frontend + API + Postgres reais, engine ABAC LIGADO, staff REAL em grupo (células por SQL),
 * clique/teclado de humano. Mesma pilha do `enquadre-052-eventos` (`ADMISSION_EXTERNALS=fake`: o Calendar é o
 * `FakeAdmissionCalendar`; `ENQUADRE_GUEST_POLICY=allowlist:example.test`). NENHUM canal real — e aqui nem há prestador.
 * O TÍTULO leva `group-simulation` para entrar no `--grep` do job `integration-e2e-group-simulation` (o grep casa o título).
 *
 *  A4 feliz — operadora em `/admin/enquadres` → "Crear evento" → acha a vacante pelo código do caso (vacante SEM Completado)
 *             → cria sem prestador → o evento aparece na lista (sem recarregar) com "0" convocados; banco: 1 evento, 0 participações.
 *  A6 alt   — mesma tela sem `enquadre_event:create`: o botão não existe.
 * Dados SINTÉTICOS ("Ficticio", e-mails @example.test).
 */
import { test, expect, type Page } from '@playwright/test';
import { insertTestPatient, insertBaseVacancy, cleanupTestPatient } from '../helpers/db-test-helper';
import {
  psql, scalar, safeSql, seedStaffInGroup, cleanupStaffAndGroup, grantCell, loginAs, ABAC_TENANT, type MockUser,
} from '../helpers/abac-stack-helper';
import { seedInterviewHost, cleanupInterviewHosts } from '../helpers/interview-host-seed';

const RUN_ID = `${Date.now()}${Math.random().toString(36).slice(2, 6)}`;
const HOST_OK = `ana.e2e113-${RUN_ID}@example.test`;
const CREATE_ROUTE = /\/api\/admin\/vacancies\/[0-9a-f-]+\/enquadre-events$/;

const chefeUid = `e2e-113-chefe-${RUN_ID}`;
const leitorUid = `e2e-113-leitor-${RUN_ID}`;
const chefe: MockUser = { uid: chefeUid, email: `${chefeUid}@e2e.test`, role: 'admin', country: 'AR' };
const leitor: MockUser = { uid: leitorUid, email: `${leitorUid}@e2e.test`, role: 'admin', country: 'AR' };

let patientId = '';
let vacancyId = '';
let hostId = '';
let chefeGroup = '';
let leitorGroup = '';

/** O código do caso como a tela o mostra (`caseNumberFormat.ts`): `EN` a partir de 1000, `#NN` quando há posição. */
function codigoDoCaso(): { digitado: string; exibido: string } {
  const n = Number(scalar(`SELECT case_number FROM patients WHERE id = '${patientId}'`));
  const ord = scalar(`SELECT coalesce(case_ordinal::text, '') FROM job_postings WHERE id = '${vacancyId}'`);
  const pos = ord === '' ? '' : `#${ord.padStart(2, '0')}`;
  return { digitado: `${n}${pos}`, exibido: `${n >= 1000 ? `EN${n}` : n}${pos}` };
}

function diaEmBuenosAires(n: number): { iso: string; digitado: string } {
  const hoje = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Argentina/Buenos_Aires', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  const [y, m, d] = hoje.split('-').map(Number);
  const iso = new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
  return { iso, digitado: `${iso.slice(5, 7)}${iso.slice(8, 10)}${iso.slice(0, 4)}` };
}

async function digitar(page: Page, testId: string, teclas: string, esperado: string): Promise<void> {
  const campo = page.getByTestId(testId);
  await campo.click();
  for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowLeft');
  await page.keyboard.type(teclas);
  await expect(campo).toHaveValue(esperado);
}

test.use({ viewport: { width: 1600, height: 1100 } });

test.describe('group-simulation enquadres-113 — criar evento pela lista global, sem prestador (spec 113) @integration', () => {
  test.setTimeout(180_000);

  test.beforeAll(() => {
    const p = insertTestPatient({ withAddress: true, firstName: 'Ficticio', lastName: `Enq113${RUN_ID}` });
    patientId = p.patientId;
    // O número do caso que a tela mostra (e que o `?case=` filtra) é o do PACIENTE; o helper o deixa NULL.
    psql(`UPDATE patients SET case_number = ${990_000 + Math.floor(Math.random() * 9_000)} WHERE id = '${patientId}'`);
    vacancyId = insertBaseVacancy({
      patientId, patientAddressId: p.addressId!, caseNumber: 990_000 + Math.floor(Math.random() * 9_000), status: 'SEARCHING', isDraft: false,
    });
    hostId = seedInterviewHost({ email: HOST_OK, displayName: 'Entrevistadora E2E113' });
    psql(`INSERT INTO tactiq_links (host_email, firebase_uid, status) VALUES ('${HOST_OK}', 'tq-e113-${RUN_ID}', 'linked')`);

    const base: Array<[string, string]> = [['vacancy', 'read'], ['patient_identity', 'read'], ['enquadre_event', 'read']];
    chefeGroup = seedStaffInGroup({ uid: chefeUid, email: chefe.email, groupName: `Enq113 Chefe ${RUN_ID}`, country: 'AR' }).groupId;
    for (const [r, a] of [...base, ['enquadre_event', 'create'] as [string, string]]) grantCell(chefeGroup, r, a);
    leitorGroup = seedStaffInGroup({ uid: leitorUid, email: leitor.email, groupName: `Enq113 Leitor ${RUN_ID}`, country: 'AR' }).groupId;
    for (const [r, a] of base) grantCell(leitorGroup, r, a);
  });

  test.afterAll(() => {
    safeSql(`DELETE FROM enquadre_events WHERE job_posting_id = '${vacancyId}'`);
    try { cleanupTestPatient(patientId); } catch (err) { console.error('[cleanup] paciente/vaga falhou (seguindo)', err); }
    safeSql(`DELETE FROM tactiq_links WHERE lower(host_email) = '${HOST_OK}'`);
    cleanupInterviewHosts([HOST_OK]);
    cleanupStaffAndGroup(chefeUid, chefeGroup);
    cleanupStaffAndGroup(leitorUid, leitorGroup);
    safeSql(`DELETE FROM iam.permission_groups WHERE tenant_id = '${ABAC_TENANT}' AND name LIKE 'Enq113 % ${RUN_ID}'`);
  });

  test('enquadres-113 A4: Crear evento → vacante pelo código do caso → sem prestador → evento na lista com 0 convocados', async ({ page }) => {
    const caso = codigoDoCaso();
    const dia = diaEmBuenosAires(40 + Math.floor(Math.random() * 200));
    await loginAs(page, chefe);
    // A lista já aberta no dia do evento: depois de criar, a linha tem de aparecer SEM recarregar a página (R5).
    await page.goto(`/admin/enquadres?from=${dia.iso}&to=${dia.iso}`);
    await expect(page.getByTestId('enquadres-page')).toBeVisible({ timeout: 30_000 });

    await page.getByTestId('enquadres-create-button').click();
    await expect(page.getByTestId('enquadres-create-drawer')).toBeVisible();
    await page.getByTestId('enquadres-create-vacancy').click();
    await page.getByTestId('enquadres-create-vacancy-search').click();
    await page.keyboard.type(caso.digitado);
    const opcao = page.getByRole('option', { name: caso.exibido, exact: true });
    await expect(opcao).toHaveCount(1, { timeout: 15_000 });
    await opcao.getByRole('button').click();
    await expect(page.getByTestId('enquadres-create-vacancy-label-chosen')).toHaveText(caso.exibido);

    await expect(page.getByTestId('enquadre-create-workers-empty')).toBeVisible({ timeout: 15_000 }); // vacante sem Completado
    await page.getByTestId(`enquadre-create-host-${hostId}`).click();
    await digitar(page, 'enquadre-create-date-input', dia.digitado, dia.iso);
    await digitar(page, 'enquadre-create-time-input', '1000AM', '10:00');
    await expect(page.getByTestId('enquadre-create-submit')).toBeEnabled();
    const criou = page.waitForResponse((r) => r.request().method() === 'POST' && CREATE_ROUTE.test(r.url()));
    await page.getByTestId('enquadre-create-submit').click();
    expect((await criou).status()).toBe(201);
    await expect(page.getByTestId('enquadre-create-drawer')).toHaveCount(0);

    expect(scalar(`SELECT count(*) FROM enquadre_events WHERE job_posting_id = '${vacancyId}' AND status = 'open' AND meet_link IS NOT NULL`)).toBe('1');
    expect(scalar(`SELECT count(*) FROM enquadre_event_participants WHERE job_posting_id = '${vacancyId}'`)).toBe('0');

    // A lista de enquadres exibe o caso por `jp.case_number` (outro campo que o da busca — ver LISTA da spec 113): acha-se a
    // linha pelo código do evento, que é único.
    const codigo = scalar(`SELECT event_code FROM enquadre_events WHERE job_posting_id = '${vacancyId}'`);
    const linha = page.getByTestId('enquadres-row').filter({ hasText: codigo });
    await expect(linha).toHaveCount(1, { timeout: 15_000 });
    await expect(linha.getByTestId('enquadres-row-convoked')).toHaveText('0');
    await expect(page.getByTestId('enquadres-page')).toHaveScreenshot('enquadres-113-evento-vazio-na-lista.png', { maxDiffPixelRatio: 0.05 });
  });

  test('enquadres-113 A6: sem enquadre_event:create o botão "Crear evento" não existe', async ({ page }) => {
    await loginAs(page, leitor);
    await page.goto('/admin/enquadres');
    await expect(page.getByTestId('enquadres-page')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('enquadres-title')).toBeVisible();
    await expect(page.getByTestId('enquadres-create-button')).toHaveCount(0);
  });
});
