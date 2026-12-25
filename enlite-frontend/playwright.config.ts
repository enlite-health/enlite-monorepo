import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './e2e',
  testMatch: '**/*.e2e.ts',
  // Spec 131: a régua visual roda só pelo playwright.visual-131.config.ts (stack + imagem Docker próprios).
  testIgnore: '**/cadastro-131/**',
  globalSetup: './e2e/global-setup.ts',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  // Fora do CI: 1 worker. undefined = metade dos núcleos (~5 Chromium) e estourava a RAM local.
  workers: 1,
  reporter: 'html',

  use: {
    baseURL: process.env.PW_BASE_URL ?? 'http://localhost:5173',
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
  },

  projects: [
    // Auth setup — signIn REAL no Firebase (enlite-prd) via UI e salva storageState (emulator é proibido no projeto)
    {
      name: 'setup',
      testMatch: '**/auth.setup.ts',
    },

    // Chromium — testes que precisam de worker auth usam test.use({ storageState }) no arquivo
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
      dependencies: ['setup'],
      testIgnore: ['**/cadastro-131/**', '**/integration/**', '**/prescreening/**', '**/admin-chat-group-picker-visual.e2e.ts', '**/admin-patient-chat-roles-visual.e2e.ts', '**/admin-patient-chat-ids-roles-visual.e2e.ts', '**/vacancy-detail-localized-edit.e2e.ts', '**/kanban-card-notes-button.e2e.ts', '**/kanban-card-blocked-notes-button.e2e.ts', '**/vacancy-enum-i18n-real.e2e.ts', '**/fsm-picker-visual.e2e.ts', '**/admin-presence-review.e2e.ts', '**/presence-time.e2e.ts', '**/period-close.e2e.ts'],
    },

    // Chromium-admin — testes admin que fazem login manual (não usam o storageState do worker)
    {
      name: 'chromium-admin',
      use: { ...devices['Desktop Chrome'] },
      testMatch: ['**/admin-chat-group-picker-visual.e2e.ts', '**/admin-patient-chat-roles-visual.e2e.ts', '**/admin-patient-chat-ids-roles-visual.e2e.ts', '**/vacancy-detail-localized-edit.e2e.ts', '**/kanban-card-notes-button.e2e.ts', '**/kanban-card-blocked-notes-button.e2e.ts', '**/vacancy-enum-i18n-real.e2e.ts', '**/kanban-column-collapse.e2e.ts', '**/worker-detail-blocked-encuadre.e2e.ts', '**/prestadores-localidad-filter-visual.e2e.ts', '**/match-modal-select-and-totals.e2e.ts', '**/management-dashboard-visual.e2e.ts', '**/management-dashboard-por-prestador.e2e.ts', '**/management-dashboard-ayuda.e2e.ts', '**/kanban-role-modal.e2e.ts', '**/kanban-schedule-modal.e2e.ts', '**/fsm-picker-visual.e2e.ts', '**/admin-presence-review.e2e.ts', '**/presence-time.e2e.ts', '**/period-close.e2e.ts'],
    },
    {
      name: 'firefox',
      use: { ...devices['Desktop Firefox'] },
      dependencies: ['setup'],
      testIgnore: ['**/cadastro-131/**', '**/integration/**', '**/prescreening/**', '**/admin-chat-group-picker-visual.e2e.ts',
        // Os três specs de chat/papel semeiam chat_ids EXCLUSIVOS com paciente
        // aleatório e escrevem os mesmos arquivos em e2e/__screenshots__/. Com
        // fullyParallel, rodar em mais de um projeto faz o segundo levar 409 no
        // índice único e os dois brigarem pelo mesmo screenshot. São visuais de
        // tela admin — chromium-admin basta.
        '**/admin-patient-chat-roles-visual.e2e.ts', '**/admin-patient-chat-ids-roles-visual.e2e.ts',
        // Baseline existe só para chromium-darwin, e o spec loga no EMULADOR
        // (os outros projetos dependem do `setup`, que loga de verdade).
        '**/fsm-picker-visual.e2e.ts',
        '**/vacancy-enum-i18n-real.e2e.ts',
        // Fila de revisão de presença (077 §6): stack local inteiro + login próprio — só no `chromium-admin`.
        '**/admin-presence-review.e2e.ts', '**/presence-time.e2e.ts', '**/period-close.e2e.ts'],
    },
    {
      name: 'webkit',
      use: { ...devices['Desktop Safari'] },
      dependencies: ['setup'],
      testIgnore: ['**/cadastro-131/**', '**/integration/**', '**/prescreening/**', '**/admin-chat-group-picker-visual.e2e.ts',
        // Os três specs de chat/papel semeiam chat_ids EXCLUSIVOS com paciente
        // aleatório e escrevem os mesmos arquivos em e2e/__screenshots__/. Com
        // fullyParallel, rodar em mais de um projeto faz o segundo levar 409 no
        // índice único e os dois brigarem pelo mesmo screenshot. São visuais de
        // tela admin — chromium-admin basta.
        '**/admin-patient-chat-roles-visual.e2e.ts', '**/admin-patient-chat-ids-roles-visual.e2e.ts',
        // Baseline existe só para chromium-darwin, e o spec loga no EMULADOR
        // (os outros projetos dependem do `setup`, que loga de verdade).
        '**/fsm-picker-visual.e2e.ts',
        '**/vacancy-enum-i18n-real.e2e.ts',
        // Fila de revisão de presença (077 §6): stack local inteiro + login próprio — só no `chromium-admin`.
        '**/admin-presence-review.e2e.ts', '**/presence-time.e2e.ts', '**/period-close.e2e.ts'],
    },

    // Integration — full-stack tests (real backend + real DB). No Firebase Emulator needed.
    // Auth is handled internally via mock_* tokens (USE_MOCK_AUTH=true on Docker backend).
    {
      name: 'integration',
      use: { ...devices['Desktop Chrome'] },
      testMatch: '**/integration/**/*.integration.e2e.ts',
      // F5 (gate `revisao-pr`, BLOCKER de CI): `admissao-cid11-ux-audit` é um SCRIPT DE AUDITORIA
      // pontual — o próprio cabeçalho dele diz "não fica no conjunto de regressão". Ele grava
      // evidência em disco e depende de emulador+catálogo semeado à mão; no runner ele nunca
      // passaria, e um erro de CARGA dele zera a listagem INTEIRA deste projeto
      // (`Total: 0 tests in 0 files` e exit 1, mesmo com `--grep` de outro spec — medido).
      // Fica no repo como evidência da auditoria de usabilidade; roda à mão, nunca no conjunto.
      testIgnore: ['**/admissao-cid11-ux-audit.integration.e2e.ts'],
    },

    // Pre-screening (spec 114, T033) — stack proprio (projeto docker p114 + servico no host), login no EMULADOR; sem `setup`.
    // Fora de `integration/`: o job de CI roda todo `e2e/integration/*.integration.e2e.ts` e la nao ha o servico.
    {
      name: 'prescreening',
      use: { ...devices['Desktop Chrome'] },
      testMatch: '**/prescreening/**/*.prescreening.e2e.ts',
    },
  ],
});
