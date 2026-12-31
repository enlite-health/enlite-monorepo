/** Spec 142 CA-4 (RF-4): the operator creates a vacancy from a contracted service and it becomes `can_apply`. */
import { test } from '@playwright/test';
import { createCase, expectCanApply, publishVacancy } from './flows';
import { loginAdmin } from './support';

test('F4: published vacancy offers the application @regression', async ({ page }) => {
  await loginAdmin(page);
  const vacancyId = await publishVacancy(page, await createCase(page));
  await expectCanApply(page, vacancyId);
});
