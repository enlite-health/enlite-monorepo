/**
 * Spec 142 CA-6 (RF-6): apply, answer the prescreening, the card moves column, the operator creates the
 * enquadre and approves. STAGE_WORKER_EMAIL must be a REGISTERED worker.
 */
import { test } from '@playwright/test';
import { approvedWorkerCase } from './flows';
import { loginAdmin } from './support';

test('F6: application goes from prescreening to approved @regression', async ({ page, browser, baseURL }) => {
  await loginAdmin(page);
  await approvedWorkerCase(page, browser, baseURL!);
});
