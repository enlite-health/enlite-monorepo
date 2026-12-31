/**
 * Spec 142: the seven-flow run against the stage. Real backend, no mock, no local stack, no global setup.
 * Env: STAGE_BASE_URL (optional), STAGE_ADMIN_EMAIL, STAGE_ADMIN_PASSWORD, STAGE_WORKER_EMAIL,
 * STAGE_WORKER_PASSWORD, E2E_OTP_CODE. Run: npx playwright test -c playwright.stage.config.ts
 */
import { defineConfig, devices } from '@playwright/test';

const ALLOWED_HOSTS = [
  'qas.enlite.health',
  'enlite-frontend-vtf37eainq-tl.a.run.app',
  'enlite-frontend-823776126002.southamerica-west1.run.app',
];

const baseURL = process.env.STAGE_BASE_URL ?? 'https://qas.enlite.health';
const target = new URL(baseURL);
if (target.protocol !== 'https:' || !ALLOWED_HOSTS.includes(target.hostname)) {
  throw new Error(`STAGE_BASE_URL refused: "${baseURL}" is not the stage (allowed hosts: ${ALLOWED_HOSTS.join(', ')}).`);
}

export default defineConfig({
  testDir: './e2e/stage',
  testMatch: '*.spec.ts',
  fullyParallel: false,
  forbidOnly: true,
  retries: 0,
  workers: 1,
  timeout: 900_000,
  expect: { timeout: 30_000 },
  reporter: 'list',
  use: {
    ...devices['Desktop Chrome'],
    baseURL,
    viewport: { width: 1600, height: 1000 },
    actionTimeout: 30_000,
    // Cloud Run cold start.
    navigationTimeout: 60_000,
    screenshot: 'only-on-failure',
    trace: 'off', // a trace would store the typed passwords
  },
});
