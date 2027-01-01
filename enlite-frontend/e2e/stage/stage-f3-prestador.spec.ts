/**
 * Spec 142 CA-3 (RF-3): a new worker registers, confirms the phone with the test code, saves an address by
 * autocomplete and uploads the documents. The account is a plus-tag of STAGE_WORKER_EMAIL: the test OTP is
 * only honored for @enlite.test addresses.
 */
import { test } from '@playwright/test';
import { registerWorker } from './register-worker';

test('F3: worker registers with address, documents and confirmed phone @regression', async ({ page }) => {
  await registerWorker(page);
});
