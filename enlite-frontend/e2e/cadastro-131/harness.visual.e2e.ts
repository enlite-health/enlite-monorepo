/**
 * Spec 131 T003 — prova do harness: semeia 1 prestadora sintética por runSQL, entra como ela em 390×844 (mock), lê na home o
 * cartão de pendências e confere a linha no banco. Sem mock de dado; nenhum canal real.
 */
import { test, expect } from '@playwright/test';
import { runSQL } from '../helpers/patient-detail-a-helper';
import { seed131, cleanup131, loginWorker131 } from './visual-131.helpers';

test('harness: semeia, entra como a prestadora e vê o cartão de pendências da home', async ({ page }) => {
  const w = seed131('harness', 1);
  try {
    expect(runSQL(`select count(*) from workers where id = '${w.workerId}'`)).toBe('1');
    await loginWorker131(page, w);
    await page.goto('/', { waitUntil: 'networkidle' });
    await expect(page.getByTestId('pending-tasks-card')).toBeVisible({ timeout: 30_000 });
  } finally {
    cleanup131(w.workerId);
  }
  expect(runSQL(`select count(*) from workers where id = '${w.workerId}'`)).toBe('0');
});
