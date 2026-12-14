/**
 * prescreening-aviso.prescreening.e2e.ts — aviso com aceite no chat (spec 120, T615), pela TELA.
 *
 * Mesma stack real do chat-117 (front, BFF, servico, Postgres, emulador); zero `page.route`; texto TODO inventado.
 * Sem o clique em "Entendi y acepto" nenhuma pergunta aparece; o clique manda a versao que a view trouxe (POST /notice)
 * e o servico grava o aceite; sessao retomada SEM aceite mostra o aviso de novo. Roda SO local: `--project=prescreening`.
 */
import { test, expect } from '@playwright/test';
import { answerCount, noticeOf, sessionRows } from '../helpers/prescreening-stack-helper';
import { NOTICE_ACCEPT, QUESTIONS, SHOT, acceptNotice, cleanupAll, openNotice, urlOf } from './chat-117-stack';

test.setTimeout(120_000);
test.afterAll(cleanupAll);

const TITLE = { es: 'Antes de empezar', 'pt-BR': 'Antes de começar' } as const;
const BUTTON = { es: 'Entendí y acepto', 'pt-BR': 'Entendi e aceito' } as const;

for (const lang of ['es', 'pt-BR'] as const) {
  test(`120 aviso ${lang}: sem aceite nenhuma pergunta aparece; o texto da versao e o botao saem no idioma`, async ({ page }) => {
    const { w } = await openNotice(page, lang, `CASO E2E 120 AVISO ${lang}`, { width: 1280, height: 800 });
    const box = page.getByTestId('prescreening-notice');
    await expect(box).toContainText(TITLE[lang]);
    await expect(box.getByRole('listitem')).toHaveCount(4);
    await expect(page.getByTestId(NOTICE_ACCEPT)).toHaveText(BUTTON[lang]);
    for (const id of ['chat-bubble', 'chat-composer', 'chat-entry', 'chat-progress']) await expect(page.getByTestId(id)).toHaveCount(0);
    await expect(page.getByTestId('prescreening-page')).not.toContainText(QUESTIONS[0].text);

    const [s] = sessionRows(w.workerId);
    expect(noticeOf(s.id)).toEqual({ version: '', accepted: false });
    expect(answerCount(s.id)).toBe(0);
    await expect(page).toHaveScreenshot(`aviso-${lang}.png`, SHOT);
  });
}

test('120 aviso: o clique manda a versao exibida, o servico grava o aceite e a primeira pergunta aparece; recarregar nao pede de novo', async ({ page }) => {
  const { w, job } = await openNotice(page, 'es', 'CASO E2E 120 AVISO CLIQUE');
  const posted = page.waitForRequest((r) => r.method() === 'POST' && /\/v1\/sessions\/[^/]+\/notice$/.test(r.url()));
  await acceptNotice(page);
  expect((await posted).postDataJSON()).toEqual({ version: 'aviso-1' });

  const [s] = sessionRows(w.workerId);
  expect(noticeOf(s.id)).toEqual({ version: 'aviso-1', accepted: true });
  await page.getByTestId('chat-entry-start').click();
  await expect(page.getByTestId('chat-progress')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('chat-bubble').filter({ hasText: QUESTIONS[0].text })).toBeVisible();

  // Sem nenhuma resposta ainda, a volta cai na ENTRADA (e nao no aviso): o aceite ja esta gravado e nao e pedido de novo.
  await page.goto(urlOf(job));
  await expect(page.getByTestId('chat-entry-start')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId(NOTICE_ACCEPT)).toHaveCount(0);
  await page.getByTestId('chat-entry-start').click();
  await expect(page.getByTestId('chat-progress')).toBeVisible({ timeout: 30_000 });
  expect(sessionRows(w.workerId)).toHaveLength(1);
});

test('120 aviso recusado: sair pelo logo sem aceitar nao gera pergunta (nem na tela, nem na rede) e nada fica gravado', async ({ page }) => {
  const entregues: string[] = [];
  page.on('response', async (r) => { if (r.url().includes('/v1/sessions')) entregues.push(await r.text().catch(() => '')); });
  const { w, job } = await openNotice(page, 'es', 'CASO E2E 120 AVISO RECUSA');
  // o aviso nao tem botao "recusar": a prestadora que nao aceita sai da tela (logo no cabecalho) ou fecha a aba
  await page.getByRole('link', { name: 'Enlite' }).first().click();
  await expect(page).not.toHaveURL(/prescreening/, { timeout: 30_000 });
  for (const id of [NOTICE_ACCEPT, 'chat-bubble', 'chat-composer', 'chat-entry', 'chat-progress']) await expect(page.getByTestId(id)).toHaveCount(0);

  expect(entregues.length, 'a medicao viu respostas do servico (zero seria "nao medi")').toBeGreaterThan(0);
  for (const corpo of entregues) expect(corpo, 'o servico nao entregou a primeira pergunta antes do aceite').not.toContain(QUESTIONS[0].text);
  const rows = sessionRows(w.workerId);
  expect(rows).toHaveLength(1);
  expect(noticeOf(rows[0].id)).toEqual({ version: '', accepted: false });
  expect(answerCount(rows[0].id)).toBe(0);

  // voltar a vaga depois: o aviso aparece de novo e continua sem pergunta
  await page.goto(urlOf(job));
  await expect(page.getByTestId(NOTICE_ACCEPT)).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('chat-bubble')).toHaveCount(0);
});

test('120 aviso: sessao retomada SEM aceite mostra o aviso de novo e nada foi gravado', async ({ page }) => {
  const { w, job } = await openNotice(page, 'es', 'CASO E2E 120 AVISO RETOMADA');
  await page.goto(urlOf(job));
  await expect(page.getByTestId(NOTICE_ACCEPT)).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('chat-bubble')).toHaveCount(0);

  const rows = sessionRows(w.workerId);
  expect(rows).toHaveLength(1);
  expect(noticeOf(rows[0].id).accepted).toBe(false);
  expect(answerCount(rows[0].id)).toBe(0);
});
