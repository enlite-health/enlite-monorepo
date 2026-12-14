/**
 * prescreening-postularse-118.prescreening.e2e.ts — spec 118 (DF-3, T602): da pagina publica da vaga, "Postularse" leva a
 * ENTRADA do chat de pre-screening (/vacantes/:id/prescreening). Stack real da 117 (zero `page.route`), dado inventado.
 * Roda SO local: `--project=prescreening`. Com CHAT_118_PRINT_DIR grava o print `postularse-{lang}.png`.
 */
import { test, expect } from '@playwright/test';
import { SHOT, cleanupAll, openVacancyPage, urlOf, type Lang } from './chat-117-stack';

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
    await expect(page.getByTestId('chat-entry-start'), 'entrada do chat').toBeVisible({ timeout: 30_000 });
    expect(popups, 'nenhuma aba nova (Talentum)').toEqual([]);
    if (process.env.CHAT_118_PRINT_DIR) {
      await page.addStyleTag({ path: SHOT.stylePath });
      await page.screenshot({ path: `${process.env.CHAT_118_PRINT_DIR}/postularse-${lang}.png`, fullPage: true });
    }
  });
}
