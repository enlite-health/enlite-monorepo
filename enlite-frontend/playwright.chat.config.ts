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
  // `inbox.chat.ts` cuts the edge and stops chat-service for the whole stack: it runs alone, after the other files,
  // even when the command line asks for more than one worker.
  projects: [
    { name: 'journeys', testIgnore: '**/inbox.chat.ts' },
    { name: 'inbox', testMatch: '**/inbox.chat.ts', dependencies: ['journeys'] },
  ],
  expect: { timeout: 20_000 },
  use: {
    ...devices['Desktop Chrome'],
    baseURL: 'http://localhost:5190',
    viewport: { width: 1280, height: 720 },
    launchOptions: { args: [`--host-resolver-rules=${HOST_RULES}`] },
  },
});
