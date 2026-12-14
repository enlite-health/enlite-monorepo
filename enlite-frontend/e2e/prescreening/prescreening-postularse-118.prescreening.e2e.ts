/**
 * prescreening-postularse-118.prescreening.e2e.ts — spec 118 (DF-3, T602): da pagina publica da vaga, "Postularse" leva a
 * chat de pre-screening (/vacantes/:id/prescreening): aviso com aceite (T615) -> entrada -> primeira pergunta. Stack real da 117
 * (zero `page.route`), dado inventado. Alternativos: cadastro incompleto (caminho de completar) e vaga sem questionario no servico
 * (409 VACANCY_CLOSED -> mensagem de indisponivel).
 * Roda SO local: `--project=prescreening`. Com CHAT_118_PRINT_DIR grava o print `postularse-{lang}.png`.
 */
import { test, expect } from '@playwright/test';
import { QUESTIONS, SHOT, acceptNotice, cleanupAll, openVacancyPage, urlOf, type Lang } from './chat-117-stack';
import { sessionRows } from '../helpers/prescreening-stack-helper';

test.setTimeout(180_000);
test.afterAll(cleanupAll);

const LABEL: Record<Lang, string> = { es: 'Postularse', 'pt-BR': 'Candidatar-se' };

for (const lang of ['es', 'pt-BR'] as const) {
  test(`118 postularse ${lang}: da pagina da vaga, o botao chega a entrada do chat, sem abrir outra aba`, async ({ page, context }) => {
    const { job } = await openVacancyPage(page, lang, `CASO E2E 118 ${lang}`);
    const button = page.getByRole('button', { name: LABEL[lang] });
    await expect(button, 'botao habilitado').toBeEnabled({ timeout: 30_000 });
    const popups: string[] = [];
    context.on('page', (p) => popups.push(p.url()));
    await button.click();
    await expect(page).toHaveURL(new RegExp(`${urlOf(job)}$`), { timeout: 30_000 });
    await acceptNotice(page);
    await expect(page.getByTestId('chat-entry-start'), 'entrada do chat').toBeVisible({ timeout: 30_000 });
    await page.getByTestId('chat-entry-start').click();
    await expect(page.getByTestId('chat-progress'), 'o chat abriu').toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('chat-bubble').filter({ hasText: QUESTIONS[0].text }), 'a primeira pergunta do questionario carregado').toBeVisible();
    expect(popups, 'nenhuma aba nova (Talentum)').toEqual([]);
    if (process.env.CHAT_118_PRINT_DIR) {
      await page.addStyleTag({ path: SHOT.stylePath });
      await page.screenshot({ path: `${process.env.CHAT_118_PRINT_DIR}/postularse-${lang}.png`, fullPage: true });
    }
  });
}

test('118 postularse com cadastro incompleto: nao ha pergunta nem sessao; a lista de pendencias leva ao perfil para completar', async ({ page }) => {
  // DEFEITO CONHECIDO (achado do e2e, medido): PrescreeningPage passa `onClose={onHome}` ao IncompleteRegistrationModal, que faz
  // `navigate(perfil); onClose()` -> o `navigate('/')` do onClose vence e a prestadora cai na home em vez do perfil. Provado: com
  // `onClose={() => undefined}` este mesmo teste passa. Fica `fail` ate o conserto (decisao do Gabriel); ao consertar, o teste passa
  // "inesperadamente" e o Playwright o reprova — e a anotacao sai.
  test.fail(true, 'defeito: o onClose do modal manda para a home depois de navegar ao perfil (PrescreeningPage.tsx)');
  const { w, job } = await openVacancyPage(page, 'es', 'CASO E2E 118 INCOMPLETO', { cadastroIncompleto: true });
  const button = page.getByRole('button', { name: LABEL.es });
  await expect(button, 'o botao depende da vaga, nao do cadastro').toBeEnabled({ timeout: 30_000 });
  await button.click();
  await expect(page).toHaveURL(new RegExp(`${urlOf(job)}$`), { timeout: 30_000 });
  const pendencias = page.getByTestId('incomplete-modal-pending-list');
  await expect(pendencias).toContainText('Nombre', { timeout: 30_000 });
  for (const id of ['chat-entry-start', 'chat-composer', 'chat-bubble', 'prescreening-notice']) await expect(page.getByTestId(id)).toHaveCount(0);
  expect(sessionRows(w.workerId), 'nenhuma sessao foi aberta no servico').toHaveLength(0);

  await pendencias.getByRole('button').first().click();
  await expect(page).toHaveURL(/\/worker\/profile\?tab=/, { timeout: 30_000 });
  await expect(page.getByTestId('prescreening-page')).toHaveCount(0);
  expect(sessionRows(w.workerId)).toHaveLength(0);
});

for (const lang of ['es', 'pt-BR'] as const) {
  test(`118 postularse ${lang}, vaga sem questionario no servico: 409 VACANCY_CLOSED vira a mensagem de indisponivel, sem aviso nem pergunta`, async ({ page }) => {
    const { w, job } = await openVacancyPage(page, lang, `CASO E2E 118 SEM QUESTIONARIO ${lang}`, { semQuestionario: true });
    const button = page.getByRole('button', { name: LABEL[lang] });
    await expect(button, 'a vaga tem o recibo da carga: o botao aparece').toBeEnabled({ timeout: 30_000 });
    const recusa = page.waitForResponse((r) => r.request().method() === 'POST' && /\/v1\/sessions$/.test(r.url()), { timeout: 30_000 });
    await button.click();
    const res = await recusa;
    expect(res.status()).toBe(409);
    expect(((await res.json()) as { code?: string }).code).toBe('VACANCY_CLOSED');
    await expect(page.getByTestId('prescreening-unavailable')).toBeVisible({ timeout: 30_000 });
    for (const id of ['prescreening-notice', 'chat-entry-start', 'chat-composer', 'chat-bubble']) await expect(page.getByTestId(id)).toHaveCount(0);
    await expect(page.getByTestId('prescreening-other-cta')).toBeVisible();
    expect(sessionRows(w.workerId), 'nenhuma sessao foi aberta').toHaveLength(0);
  });
}
