/**
 * Verification email link, end to end: account → "Revisá tu correo" → resend → the link of the email → record linked.
 *
 * Real here: the Firebase emulator (accounts, codes, `email_verified`), the API and Postgres. The browser's Identity
 * Toolkit calls are redirected to the emulator and answered by it. The stack's API runs on mock auth, so the token is
 * only re-wrapped: uid, email and `email_verified` come from the emulator's own token, never from this file.
 */
import { test, expect, type Page } from '@playwright/test';
import { runSQL } from '../helpers/patient-detail-c-helper';
import { tokenFor, type MockUser } from '../helpers/abac-stack-helper';

const EMULATOR = process.env.E2E_FIREBASE_EMULATOR ?? 'http://127.0.0.1:9099';
const PROJECT = process.env.E2E_FIREBASE_EMULATOR_PROJECT ?? 'demo-no-project';
const STAMP = Date.now();
const DOMAIN = `verificar-${STAMP}.e2e.local`;
const PASSWORD = 'SenhaTeste123!';

async function toolkit<T>(method: string, body: object): Promise<T> {
  const res = await fetch(`${EMULATOR}/identitytoolkit.googleapis.com/v1/accounts:${method}?key=any`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  expect(res.ok, `emulator refused ${method}`).toBe(true);
  return (await res.json()) as T;
}

const createAccount = (email: string) =>
  toolkit<{ idToken: string; localId: string }>('signUp', { email, password: PASSWORD, returnSecureToken: true });

const isVerified = async (idToken: string): Promise<boolean> =>
  (await toolkit<{ users: { emailVerified?: boolean }[] }>('lookup', { idToken })).users[0].emailVerified === true;

async function verificationCodes(email: string): Promise<string[]> {
  const res = await fetch(`${EMULATOR}/emulator/v1/projects/${PROJECT}/oobCodes`);
  const { oobCodes } = (await res.json()) as { oobCodes: { email: string; requestType: string; oobCode: string }[] };
  return oobCodes.filter((c) => c.email === email && c.requestType === 'VERIFY_EMAIL').map((c) => c.oobCode);
}

/** The record as the import left it: synthetic login, no phone, so only the verified email can recover it. */
const importedRecord = (email: string): string =>
  runSQL(`INSERT INTO workers (auth_uid, email, status, country) VALUES ('anacareimport_${STAMP}_${email.split('@')[0]}', '${email}', 'INCOMPLETE_REGISTER', 'AR') RETURNING id`).split('\n')[0].trim();
const loginOf = (id: string): string => runSQL(`SELECT auth_uid FROM workers WHERE id = '${id}'`).trim();

async function useEmulator(page: Page): Promise<void> {
  for (const host of ['identitytoolkit', 'securetoken']) {
    await page.route(`**/${host}.googleapis.com/**`, async (route) => {
      const url = new URL(route.request().url());
      await route.fulfill({ response: await route.fetch({ url: `${EMULATOR}/${url.hostname}${url.pathname}${url.search}` }) });
    });
  }
  await page.route(/localhost:\d+\/(api|v1)\//, async (route) => {
    const headers = route.request().headers();
    const jwt = headers.authorization?.replace('Bearer ', '');
    if (!jwt) return route.continue();
    const claims = JSON.parse(Buffer.from(jwt.split('.')[1], 'base64url').toString()) as { user_id: string; email: string; email_verified: boolean };
    const user: MockUser = { uid: claims.user_id, email: claims.email, role: 'worker', country: 'AR', email_verified: claims.email_verified };
    return route.continue({ headers: { ...headers, authorization: `Bearer ${tokenFor(user)}` } });
  });
  await page.addInitScript(() => localStorage.setItem('i18nextLng', 'es'));
}

async function typeInto(page: Page, selector: string, text: string): Promise<void> {
  const field = page.locator(selector);
  await field.click();
  await expect(field).toBeFocused();
  await page.keyboard.type(text);
  await expect(field).toHaveValue(text);
}

const openLink = (page: Page, code: string) => page.goto(`/auth/action?mode=verifyEmail&oobCode=${encodeURIComponent(code)}`);

test.describe('@integration enlace de verificación de correo', () => {
  test.setTimeout(120_000);

  test.afterAll(() => {
    try { runSQL(`DELETE FROM workers WHERE email LIKE '%@${DOMAIN}'`); } catch { /* cleanup must not hide the result */ }
  });

  test('blocked at "Revisá tu correo" → resend → link of the email → the record belongs to the login', async ({ page }) => {
    const email = `ficha@${DOMAIN}`;
    const recordId = importedRecord(email);
    const { localId } = await createAccount(email);
    await useEmulator(page);

    await page.goto('/login');
    await typeInto(page, 'input[type="email"]', email);
    await typeInto(page, 'input[type="password"]', PASSWORD);
    await page.getByRole('button', { name: /Iniciar sesi/i }).click();
    await expect(page.getByRole('heading', { name: 'Revisá tu correo' })).toBeVisible({ timeout: 30_000 });
    expect(loginOf(recordId)).not.toBe(localId);

    await page.getByRole('button', { name: 'Reenviar enlace' }).click();
    await expect.poll(async () => (await verificationCodes(email)).length, { timeout: 15_000 }).toBe(1);
    const [code] = await verificationCodes(email);

    await openLink(page, code);
    await page.getByRole('button', { name: 'Verificar mi correo' }).click();
    await expect(page.getByRole('heading', { name: 'Correo verificado' })).toBeVisible();
    await page.getByRole('button', { name: 'Continuar' }).click();

    await expect(page).toHaveURL((url) => url.pathname === '/', { timeout: 30_000 });
    expect(loginOf(recordId)).toBe(localId);
  });

  test('link opened without a session: opening redeems nothing, the click verifies', async ({ page }) => {
    const email = `otro-equipo@${DOMAIN}`;
    const { idToken } = await createAccount(email);
    await toolkit('sendOobCode', { requestType: 'VERIFY_EMAIL', idToken });
    const [code] = await verificationCodes(email);
    await useEmulator(page);

    await openLink(page, code);
    const button = page.getByRole('button', { name: 'Verificar mi correo' });
    await expect(button).toBeVisible();
    expect(await isVerified(idToken)).toBe(false);

    await button.click();
    await expect(page.getByRole('heading', { name: 'Correo verificado' })).toBeVisible();
    expect(await isVerified(idToken)).toBe(true);
  });

  test('dead link: explains the next step and returns to the login, not to the panel', async ({ page }) => {
    await useEmulator(page);
    await openLink(page, 'codigo-invalido');
    await page.getByRole('button', { name: 'Verificar mi correo' }).click();
    await expect(page.getByRole('heading', { name: 'Este enlace es inválido o expiró' })).toBeVisible();
    await expect(page.getByText('Reenviar enlace')).toBeVisible();

    await page.getByRole('button', { name: 'Volver al inicio de sesión' }).click();
    await expect(page).toHaveURL((url) => url.pathname === '/login' && url.search === '');
  });
});
