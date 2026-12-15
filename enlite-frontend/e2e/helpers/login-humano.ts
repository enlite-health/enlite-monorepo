/**
 * Login HUMANO no stack real (emulador do Firebase + API + Vite): cria a conta no emulador, carimba o
 * claim `admin`, garante a linha em `users` e entra pela TELA de login (click + `keyboard.type`),
 * como a régua humana manda (memória `e2e-humano-nao-e-fill`). Compartilhado pelos specs de
 * integração do projeto terapêutico, catálogo e cobertura (antes, três cópias idênticas).
 */
import { expect, type Page } from '@playwright/test';
import { runSQL } from './patient-detail-c-helper';
import { monolithSql } from './prescreening-stack-helper';
import { ensureDefaultCountries } from './country-grant-e2e';

const EMULATOR = process.env.E2E_FIREBASE_EMULATOR || 'http://127.0.0.1:9099';
const EMULATOR_PROJECT = 'demo-no-project';
const STAFF_PASSWORD = 'TestAdmin123!';

function signInWithPassword(staffEmail: string): Promise<Response> {
  return fetch(`${EMULATOR}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=any`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: staffEmail, password: STAFF_PASSWORD, returnSecureToken: true }),
  });
}

/** `country`: claim exigida onde o ABAC está ligado (sem ela, staff recebe 403/zero linhas); omitido = comportamento de sempre. */
export async function loginComoHumano(page: Page, staffEmail: string, displayName: string, country?: string): Promise<void> {
  const signUp = await fetch(`${EMULATOR}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=any`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: staffEmail, password: STAFF_PASSWORD, returnSecureToken: true }),
  });
  const auth = signUp.ok ? signUp : await signInWithPassword(staffEmail);
  expect(auth.ok).toBe(true);
  const { localId } = (await auth.json()) as { localId: string };
  const claims = await fetch(`${EMULATOR}/identitytoolkit.googleapis.com/v1/projects/${EMULATOR_PROJECT}/accounts:update`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer owner' },
    body: JSON.stringify({ localId, customAttributes: JSON.stringify({ role: 'admin', ...(country ? { country } : {}) }) }),
  });
  expect(claims.ok).toBe(true);
  runSQL(`INSERT INTO users (firebase_uid, email, display_name, role, is_active, email_verified) VALUES ('${localId}', '${staffEmail}', '${displayName}', 'admin', true, true) ON CONFLICT (firebase_uid) DO NOTHING`);
  await page.addInitScript(() => localStorage.setItem('i18nextLng', 'es'));
  await page.goto('/login?next=%2Fadmin');
  await page.locator('input[type="email"]').click();
  await page.keyboard.type(staffEmail);
  await page.locator('input[type="password"]').click();
  await page.keyboard.type(STAFF_PASSWORD);
  await page.getByRole('button', { name: /Iniciar sesi/i }).click();
  await expect(page).not.toHaveURL(/login/, { timeout: 30_000 });
}

/** ID token do emulador para a conta criada por `loginComoHumano` (chamada direta à API com a mesma identidade da tela). */
export async function idTokenHumano(staffEmail: string): Promise<string> {
  const res = await signInWithPassword(staffEmail);
  expect(res.ok).toBe(true);
  return ((await res.json()) as { idToken: string }).idToken;
}

/** Operador entra pela tela de login. O ABAC do monolito exige pais por GRUPO (claim sozinha da 403 COUNTRY_SCOPE_REQUIRED). */
export async function loginOperadorAbac(page: Page, operador: { email: string; nome: string }): Promise<void> {
  await loginComoHumano(page, operador.email, operador.nome, 'AR');
  const [[uid]] = monolithSql(`SELECT firebase_uid FROM users WHERE email = '${operador.email}'`);
  ensureDefaultCountries(uid, 'admin', []);
}
