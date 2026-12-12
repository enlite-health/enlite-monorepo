/**
 * phone-input-android-caret.e2e.ts
 *
 * Bug: no Android, digitar o WhatsApp rápido embaralhava o número — o cursor "voltava" no meio da
 * digitação. Causa: o input-format (dentro do react-phone-number-input) reposiciona o cursor num
 * setTimeout(0) quando o user-agent é Android; a tecla seguinte chegava antes do timeout.
 * Conserto: PhoneInputIntl desliga o smartCaret no Android.
 *
 * Medido antes do conserto (Pixel 7, 5 rodadas de 11 dígitos): 3 de 5 números saíram errados.
 * Por isso o teste repete a digitação: com o defeito de volta, passar 5 vezes seguidas é ~1%.
 *
 * Usa /register (pública, sem login): o campo é o mesmo PhoneInputIntl da tela "Falta tu celular".
 */

import { test, expect, devices } from '@playwright/test';

// Só o user-agent: é ele que liga o caminho do Android no input-format (e o isMobile do device
// não roda no projeto firefox).
test.use({
  userAgent: devices['Pixel 7'].userAgent,
  viewport: { width: 412, height: 839 },
  storageState: { cookies: [], origins: [] },
});

test.describe('PhoneInputIntl — digitação rápida no Android', () => {
  test('o número digitado sai na ordem, sem o cursor voltar', async ({ page }) => {
    await page.goto('/register');
    const input = page.locator('.phone-input-wrapper input[type="tel"]').first();
    await expect(input).toBeVisible({ timeout: 10_000 });

    for (let round = 0; round < 5; round++) {
      await input.click();
      await page.keyboard.press('ControlOrMeta+a');
      await page.keyboard.press('Backspace');
      await page.keyboard.type('91123456789', { delay: 0 });
      await expect(input).toHaveValue('+54 9 11 2345 6789');
    }

    await expect(page.locator('.phone-input-wrapper').first()).toHaveScreenshot('phone-input-android-digitado.png');
  });
});
