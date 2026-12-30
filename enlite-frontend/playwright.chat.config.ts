import { defineConfig, devices } from '@playwright/test';

/**
 * Spec 134 (F13-19): the panel chat from end to end, against the local stack of `e2e/chat/stack.sh` (real engine,
 * chat-service, worker-functions and both databases). `*.chat.ts` stays out of the CI's `testMatch` on purpose.
 */

// The browser cannot reach anything outside this machine, except the web fonts the panel imports (static files).
const HOST_RULES = [
  'MAP * ~NOTFOUND',
  'EXCLUDE localhost',
  'EXCLUDE 127.0.0.1',
  'EXCLUDE fonts.googleapis.com',
  'EXCLUDE fonts.gstatic.com',
].join(', ');

export default defineConfig({
  testDir: './e2e/chat',
  testMatch: '**/*.chat.ts',
  workers: 1,
  retries: 0,
  timeout: 180_000,
  expect: { timeout: 20_000 },
  use: {
    ...devices['Desktop Chrome'],
    baseURL: 'http://localhost:5190',
    viewport: { width: 1280, height: 720 },
    launchOptions: { args: [`--host-resolver-rules=${HOST_RULES}`] },
  },
});
