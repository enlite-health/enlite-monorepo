/** Spec 148 (T018): the coordination chat on the stage panel. Synthetic data only. */
import { expect, test } from '@playwright/test';
import { login } from './session';

/** Group of the synthetic patient c7dcb3e9-2486-4927-9816-2709684a0108. */
const CONVERSATION_ID = '15221177-0990-4b89-804e-2057b2c51a63';
const MENU = 'Mensajería';

test('inbox: the coordinator opens the patient group and sends a message @critical', async ({ page }, testInfo) => {
  await login(page, '018-com-servicos');

  await page.getByText(MENU, { exact: true }).click();
  await expect(page.getByTestId('chat-page')).toBeVisible();
  await page.locator(`[data-conversation-id="${CONVERSATION_ID}"]`).click();
  const pane = page.getByTestId('chat-conversation-pane');
  await expect(pane).toBeVisible();

  const canary = `CANARIO-148-${Date.now().toString(36)}`;
  const composer = page.getByTestId('chat-composer');
  await composer.click();
  await page.keyboard.type(canary);
  await expect(composer).toHaveValue(canary);
  await page.keyboard.press('Enter');

  const bubble = page.getByTestId('chat-message').filter({ hasText: canary });
  await expect(bubble).toHaveCount(1);
  await expect(bubble).toContainText('Enviado');
  await pane.screenshot({ path: testInfo.outputPath('inbox-sent.png') });
});

test('no access: a recruiter has no menu item and the direct route says so @critical', async ({ page }) => {
  await login(page, 'recruiter');

  await page.goto('/admin/chat');
  // The notice shows only after the permissions load, the same ones that filter the menu.
  await expect(page.getByTestId('chat-no-access')).toBeVisible();
  // The sidebar is on screen, so the missing item below is a real absence.
  await expect(page.getByText('Roles de grupos', { exact: true })).toBeVisible();
  await expect(page.getByText(MENU, { exact: true })).toHaveCount(0);
});
