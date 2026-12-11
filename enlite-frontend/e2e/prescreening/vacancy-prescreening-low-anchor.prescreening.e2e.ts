/**
 * vacancy-prescreening-low-anchor.prescreening.e2e.ts — campo "Ejemplo de respuesta que NO cumple" na aba Talentum da vaga
 * (spec 116, T607; D-22, CA-13). Casos (a)-(d) do tasks.md + (e) valor digitado persiste.
 *
 * Stack REAL isolado (projeto docker e2e116): monolito (API 8095 + Postgres 5451) + Vite 5176. Sem prescreening-service: a tela
 * so fala com o monolito. Vaga sem `talentum_project_id` = NOT_PUBLISHED: o propagate nao chama a Talentum (zero canal real).
 * Oraculo = o banco (`job_posting_prescreening_questions.low_anchor`), nao a tela. Texto de pergunta e de exemplo INVENTADO.
 * Digitacao de humano: click + keyboard.type + valor lido de volta (nunca fill()).
 * Roda SO local: `--project=prescreening`.
 */
import { test, expect, type Page } from '@playwright/test';
import { insertMinimalVacancy, cleanupMinimalVacancy } from '../helpers/eligibility-worker-helper';
import { monolithSql } from '../helpers/prescreening-stack-helper';
import { loginAsKanbanAdmin } from '../helpers/talentumWebhookHelper';

const Q1 = 'Pergunta inventada UM';
const Q2 = 'Pergunta inventada DOIS';
const ANCHOR = 'exemplo inventado que nao cumpre UM';

const vacancies: string[] = [];

/** Vaga nova com 2 perguntas: a 1a COM ancora, a 2a sem. Seed por SQL (o fixture da tela e o banco). */
function novaVaga(): string {
  const id = insertMinimalVacancy();
  vacancies.push(id);
  const ins = (order: number, q: string, anchor: string | null) =>
    monolithSql(
      `INSERT INTO job_posting_prescreening_questions (job_posting_id, question_order, question, response_type, desired_response, weight, required, analyzed, early_stoppage, low_anchor) ` +
        `VALUES ('${id}', ${order}, '${q}', ARRAY['text','audio'], 'esperado inventado ${order}', 5, false, true, false, ${anchor === null ? 'NULL' : `'${anchor}'`})`,
    );
  ins(1, Q1, ANCHOR);
  ins(2, Q2, null);
  return id;
}

/** low_anchor por pergunta (chave = texto), lido do banco. NULL vem como ''. Marca `<NULL>` para distinguir de vazio. */
function ancoras(id: string): Record<string, string> {
  const rows = monolithSql(
    `SELECT question, coalesce(low_anchor, '<NULL>') FROM job_posting_prescreening_questions WHERE job_posting_id = '${id}' ORDER BY question_order`,
  );
  return Object.fromEntries(rows.map(([q, a]) => [q, a]));
}

async function abrirAba(page: Page, id: string) {
  await loginAsKanbanAdmin(page);
  await page.goto(`/admin/vacancies/${id}`);
  await page.getByTestId('vacancy-tab-talentum').click();
  await expect(page.getByTestId('vacancy-prescreening-config')).toBeVisible();
  await expect(page.getByTestId('prescreening-low-anchor-0')).toBeVisible({ timeout: 15_000 });
}

/** Digita como gente: foco por click, limpa com o teclado, digita tecla a tecla e le o valor de volta. */
async function digitar(page: Page, campo: ReturnType<Page['locator']>, texto: string) {
  await campo.click();
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.press('Backspace');
  if (texto) await page.keyboard.type(texto, { delay: 5 });
  await expect(campo).toHaveValue(texto);
}

async function salvar(page: Page) {
  const resp = page.waitForResponse((r) => r.url().includes('/prescreening-config') && r.request().method() === 'POST');
  await page.getByRole('button', { name: 'Guardar Configuración' }).click();
  expect((await resp).status()).toBe(200);
  await expect(page.getByTestId('prescreening-feedback')).toContainText('Configuración guardada con éxito');
}

test.describe('Pre-screening 116 T607 — exemplo que nao cumpre (stack real)', () => {
  test.afterAll(() => {
    for (const id of vacancies) {
      monolithSql(`DELETE FROM job_posting_prescreening_questions WHERE job_posting_id = '${id}'`);
      cleanupMinimalVacancy(id);
    }
  });

  test('o campo aparece com o aviso, carregado do banco, e a tela tem screenshot', async ({ page }) => {
    const id = novaVaga();
    await abrirAba(page, id);
    await expect(page.getByTestId('prescreening-low-anchor-0')).toHaveValue(ANCHOR);
    await expect(page.getByTestId('prescreening-low-anchor-1')).toHaveValue('');
    await expect(page.getByText('Ejemplo de respuesta que NO cumple').first()).toBeVisible();
    await expect(page.getByText('Escribilo vos; no copies respuestas de postulantes.').first()).toBeVisible();
    await expect(page.getByTestId('prescreening-low-anchor-0').locator('..')).toHaveScreenshot('low-anchor-campo.png', { maxDiffPixelRatio: 0.02 });
  });

  test('(a) salvar mudando so o peso: a ancora fica igual', async ({ page }) => {
    const id = novaVaga();
    await abrirAba(page, id);
    const peso = page.locator('input[type="number"]').first();
    await peso.click();
    await page.keyboard.press('ControlOrMeta+A');
    await page.keyboard.type('7');
    await expect(peso).toHaveValue('7');
    await salvar(page);
    expect(ancoras(id)).toEqual({ [Q1]: ANCHOR, [Q2]: '<NULL>' });
    expect(monolithSql(`SELECT weight FROM job_posting_prescreening_questions WHERE job_posting_id = '${id}' AND question_order = 1`)).toEqual([['7']]);
  });

  test('(b) apagar o campo: NULL no banco', async ({ page }) => {
    const id = novaVaga();
    await abrirAba(page, id);
    await digitar(page, page.getByTestId('prescreening-low-anchor-0'), '');
    await salvar(page);
    expect(ancoras(id)).toEqual({ [Q1]: '<NULL>', [Q2]: '<NULL>' });
  });

  test('(c) editar o texto da pergunta que tem ancora: a ancora continua nela', async ({ page }) => {
    const id = novaVaga();
    await abrirAba(page, id);
    const texto = page.getByPlaceholder('¿Cuál es tu experiencia con pacientes TEA?').first();
    await expect(texto).toHaveValue(Q1);
    await texto.click();
    await page.keyboard.press('ControlOrMeta+End');
    await page.keyboard.type(' editada', { delay: 5 });
    await expect(texto).toHaveValue(`${Q1} editada`);
    await salvar(page);
    expect(ancoras(id)).toEqual({ [`${Q1} editada`]: ANCHOR, [Q2]: '<NULL>' });
  });

  test('(d) campo so com espacos: salva 200 e fica NULL no banco', async ({ page }) => {
    const id = novaVaga();
    await abrirAba(page, id);
    await digitar(page, page.getByTestId('prescreening-low-anchor-1'), '   ');
    await salvar(page);
    expect(ancoras(id)).toEqual({ [Q1]: ANCHOR, [Q2]: '<NULL>' });
  });

  test('(e) valor digitado numa pergunta sem ancora persiste', async ({ page }) => {
    const id = novaVaga();
    await abrirAba(page, id);
    await digitar(page, page.getByTestId('prescreening-low-anchor-1'), 'outro exemplo inventado DOIS');
    await salvar(page);
    expect(ancoras(id)).toEqual({ [Q1]: ANCHOR, [Q2]: 'outro exemplo inventado DOIS' });
  });
});
