/**
 * Spec 148 (T018): the coordination chat on the STAGE panel, through the screen. Real backend, no data double.
 * `*.chat-stage.ts` stays out of the CI's `testMatch` on purpose.
 * Run: npx playwright test -c e2e/chat-stage/playwright.config.ts
 */
import { defineConfig, devices } from '@playwright/test';

const STAGE_PANEL = 'https://qas.enlite.health';
const baseURL = process.env.STAGE_BASE_URL ?? STAGE_PANEL;
if (baseURL !== STAGE_PANEL) {
  throw new Error(`STAGE_BASE_URL refused: "${baseURL}" is not exactly ${STAGE_PANEL}.`);
}

// A failed test would otherwise write a page snapshot (error-context.md), input values included.
process.env.PLAYWRIGHT_NO_COPY_PROMPT = '1';

export default defineConfig({
  testDir: '.',
  testMatch: '*.chat-stage.ts',
  outputDir: '../../test-results/chat-stage',
  forbidOnly: true,
  retries: 0,
  workers: 1,
  timeout: 180_000,
  expect: { timeout: 30_000 },
  reporter: 'list',
  use: {
    ...devices['Desktop Chrome'],
    baseURL,
    viewport: { width: 1280, height: 720 },
    actionTimeout: 30_000,
    // Cloud Run cold start.
    navigationTimeout: 60_000,
    // A trace, video or failure screenshot would store what was typed at login.
    trace: 'off',
    video: 'off',
    screenshot: 'off',
  },
});
