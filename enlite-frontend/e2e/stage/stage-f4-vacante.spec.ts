/** Spec 142 CA-4 (RF-4): the operator creates a vacancy from a contracted service and it becomes `can_apply`. */
import { expect, test } from '@playwright/test';
import { createCase, expectCanApply, publishVacancy } from './flows';
import { loginAdmin } from './support';

test('F4: published vacancy offers the application @regression', async ({ page, baseURL }) => {
  await loginAdmin(page);
  const vacancyId = await publishVacancy(page, await createCase(page));
  await expectCanApply(page, vacancyId);

  // Links a person copies from the panel open this environment, never production.
  await page.goto(`/admin/vacancies/${vacancyId}`);
  await page.getByRole('button', { name: 'Links', exact: true }).click();
  const links = page.getByTestId('vacancy-social-links-card');
  await expect(links).toContainText(`${new URL(baseURL!).origin}/vacantes/caso`);
  await expect(links).not.toContainText('app.enlite.health');
});
