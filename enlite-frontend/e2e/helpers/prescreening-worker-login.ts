/**
 * prescreening-worker-login.ts — login REAL de prestadora pelo emulador do Firebase (spec 114, T033).
 *
 * Cria/entra a conta do emulador com o e-mail da prestadora, grava as claims `{ role: 'worker', country: 'AR' }`
 * (o servico exige `country`), liga `workers.auth_uid` ao `localId` e entra pela TELA de login (click + keyboard.type).
 * Sem `page.route`, sem troca de token: o mesmo token do emulador vale no monolito e no servico.
 */
import { expect, type Page } from '@playwright/test';
import { monolithSql } from './prescreening-stack-helper';

const EMULATOR = process.env.E2E_FIREBASE_EMULATOR || 'http://127.0.0.1:9391';
const EMULATOR_PROJECT = 'demo-no-project';
const PASSWORD = 'TestWorker123!';

const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  fetch(`${EMULATOR}/${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });

/** Conta do emulador + claims + `auth_uid` no monolito. Devolve o `localId` (uid do Firebase). */
export async function provisionEmulatorWorker(workerId: string, email: string): Promise<string> {
  const creds = { email, password: PASSWORD, returnSecureToken: true };
  const signUp = await post('identitytoolkit.googleapis.com/v1/accounts:signUp?key=any', creds);
  const auth = signUp.ok ? signUp : await post('identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=any', creds);
  expect(auth.ok).toBe(true);
  const { localId } = (await auth.json()) as { localId: string };
  const claims = await post(
    `identitytoolkit.googleapis.com/v1/projects/${EMULATOR_PROJECT}/accounts:update`,
    { localId, customAttributes: JSON.stringify({ role: 'worker', country: 'AR' }) },
    { Authorization: 'Bearer owner' },
  );
  expect(claims.ok).toBe(true);
  monolithSql(`UPDATE workers SET auth_uid = '${localId}' WHERE id = '${workerId}'`);
  return localId;
}

/** `w` vem de `insertAptoWorker()` (ou `insertEligibilityWorker({ firstName: false })` no caso incompleto). */
export async function loginAsEmulatorWorker(
  page: Page,
  w: { workerId: string; email: string },
  opts: { lang?: 'es' | 'pt-BR'; next?: string } = {},
): Promise<void> {
  const { lang = 'es', next = '/' } = opts;
  await provisionEmulatorWorker(w.workerId, w.email);
  await page.addInitScript((l) => localStorage.setItem('i18nextLng', l), lang);
  await page.goto(`/login?next=${encodeURIComponent(next)}`);
  await page.locator('input[type="email"]').click();
  await page.keyboard.type(w.email);
  await page.locator('input[type="password"]').click();
  await page.keyboard.type(PASSWORD);
  await page.locator('button[type="submit"]').click();
  await expect(page).not.toHaveURL(/\/login/, { timeout: 30_000 });
}
