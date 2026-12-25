/**
 * Spec 131 — régua visual tela a tela (comportamento + pixel), contra o stack real (Postgres/API de teste).
 * Roda SÓ pela imagem mcr.microsoft.com/playwright:v<versão do @playwright/test>-noble (baseline `*-linux.png`),
 * via e2e/cadastro-131/run-visual-131.sh. Sem globalSetup (login é mock por teste); sem retry; testes independentes.
 */
import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './e2e/cadastro-131',
  testMatch: '**/*.visual.e2e.ts',
  fullyParallel: false,
  retries: 0,
  workers: 1,
  reporter: [['list']],
  expect: { toHaveScreenshot: { animations: 'disabled' } },
  use: {
    baseURL: process.env.E2E_BASE_URL,
    timezoneId: 'America/Argentina/Buenos_Aires',
    locale: 'es-AR',
    trace: 'off',
    screenshot: 'only-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
});
