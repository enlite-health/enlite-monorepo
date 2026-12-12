/**
 * prescreening-entrada-117.prescreening.e2e.ts — a TELA DE ENTRADA do chat de pre-screening (spec 117, Fase 4; DF-19).
 *
 * Mesma stack real do chat-117 (zero `page.route`). Descricao da vaga INVENTADA, posta por SQL. Texto nada copiado da referencia.
 * Roda SO local: `--project=prescreening`. Com CHAT_117_PRINT_DIR grava os prints sem mascara `entrada-{lang}-{largura}.png`.
 */
import { test, expect, type Page } from '@playwright/test';
import { readTextContrastRatio } from '../helpers/contrast-helper';
import { ANSWERS, DESCRIPTION_LINES, SHOT, cleanupAll, composer, openChat, openEntry, say, type Lang } from './chat-117-stack';

test.setTimeout(180_000);
test.afterAll(cleanupAll);

const SIZES = [{ width: 360, height: 740 }, { width: 768, height: 1024 }, { width: 1280, height: 800 }];
const INVITE: Record<Lang, RegExp> = {
  es: /la búsqueda de CASO (EN)?\d+-\d+ en Enlite Health/,
  'pt-BR': /a busca de CASO (EN)?\d+-\d+ na Enlite Health/,
};

async function eyePrint(page: Page, nome: string): Promise<void> {
  if (!process.env.CHAT_117_PRINT_DIR) return;
  await page.addStyleTag({ path: SHOT.stylePath });
  await page.screenshot({ path: `${process.env.CHAT_117_PRINT_DIR}/${nome}.png`, fullPage: true });
}

for (const lang of ['es', 'pt-BR'] as const) {
  test(`117 entrada ${lang}: caso na frase, cards lado a lado, sem rolagem lateral, contraste >= 7, header so de md, expandir e comecar`, async ({ page }) => {
    await openEntry(page, lang, `CASO E2E 117 ENTRADA ${lang}`, SIZES[0], undefined, DESCRIPTION_LINES);
    const entry = page.getByTestId('chat-entry');
    const invite = page.getByTestId('chat-entry-invite');
    const desc = page.getByTestId('chat-entry-description');
    const toggle = page.getByTestId('chat-entry-toggle');
    const header = page.locator('[data-testid=prescreening-page] > header');
    const footer = page.locator('[data-testid=prescreening-page] > footer');
    for (const size of SIZES) {
      await page.setViewportSize(size);
      const tag = `${lang} ${size.width}px`;
      await expect(invite, `caso visivel ${tag}`).toHaveText(INVITE[lang]);
      expect(await invite.textContent(), `sem null/undefined ${tag}`).not.toMatch(/null|undefined/);
      const w = await page.evaluate(() => [document.documentElement.scrollWidth, innerWidth]);
      expect(w[0], `sem rolagem horizontal ${tag}`).toBeLessThanOrEqual(w[1]);
      // Coluna centralizada na janela (pedido do Gabriel, 12/12): margens esquerda e direita iguais.
      const box = (await page.getByTestId('chat-entry').boundingBox())!;
      expect(Math.abs(box.x - (size.width - box.x - box.width)), `coluna centralizada ${tag}`).toBeLessThanOrEqual(1);
      if (size.width < 768) { await expect(header, `header oculto ${tag}`).toBeHidden(); await expect(footer).toBeHidden(); }
      else { await expect(header, `header visivel ${tag}`).toBeVisible(); await expect(footer).toBeVisible(); }
      const cards = await entry.locator('.grid > div').evaluateAll((els) => els.map((e) => { const r = e.getBoundingClientRect(); return [r.left, r.top, r.right]; }));
      expect(cards, `2 cards ${tag}`).toHaveLength(2);
      expect(cards[0][1], `cards na mesma linha ${tag}`).toBe(cards[1][1]);
      expect(cards[0][2], `card 1 antes do 2 ${tag}`).toBeLessThanOrEqual(cards[1][0]);
      // Contraste medido (>= 7) do paragrafo, dos dois textos dos cards, da descricao, do chip e do rotulo.
      const textos = [invite, desc, entry.locator('.grid p').nth(1), entry.locator('.grid p').nth(3), entry.locator('p').first(), entry.locator('.rounded-pill p')];
      for (const [i, loc] of textos.entries()) {
        expect(await readTextContrastRatio(loc), `contraste do texto #${i} ${tag}`).toBeGreaterThanOrEqual(7);
      }
      await eyePrint(page, `entrada-${lang}-${size.width}`);
    }
    // Expandir: recolhida = 3 linhas (nao cortada no meio de linha) e a caixa cresce ao expandir.
    await page.setViewportSize(SIZES[0]);
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    const clamped = (await desc.boundingBox())!.height;
    expect(await desc.evaluate((el) => el.scrollHeight > el.clientHeight), 'texto longo precisa do clamp').toBe(true);
    await expect(page).toHaveScreenshot(`entrada-${lang}-360.png`, { ...SHOT });
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect((await desc.boundingBox())!.height, 'expandir aumenta a caixa').toBeGreaterThan(clamped + 20);
    await expect(desc).toContainText(DESCRIPTION_LINES[3]);
    await page.setViewportSize(SIZES[1]);
    await expect(page).toHaveScreenshot(`entrada-${lang}-768-expandida.png`, { ...SHOT });
    await page.setViewportSize(SIZES[2]);
    await expect(page).toHaveScreenshot(`entrada-${lang}-1280-expandida.png`, { ...SHOT });
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await page.getByTestId('chat-entry-start').click();
    await expect(page.getByTestId('chat-progress')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('chat-entry')).toHaveCount(0);
  });
}

// Pedidos do Gabriel (12/12): o caso aparece ao lado da profissao na faixa da vaga; o campo nao perde o foco ao enviar.
test('117 foco e caso: campo segue focado depois de enviar e a faixa da vaga traz o caso', async ({ page }) => {
  await openChat(page, 'es', 'Acompanante demo foco');
  await expect(page.getByTestId('chat-job-strip')).toHaveText(/· CASO (EN)?\d+-\d+/);
  await say(page, ANSWERS[0]);
  await expect(composer(page), 'foco depois do envio').toBeFocused();
  await page.keyboard.type('sigo escribiendo');
  await expect(composer(page), 'digita sem clicar de novo').toHaveValue('sigo escribiendo');
});
