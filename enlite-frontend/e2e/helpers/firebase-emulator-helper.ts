/**
 * Real Firebase Auth emulator for screen e2e: accounts, email codes and the browser redirect to it. The emulator serves
 * each Google host under the FIRST path segment (`/identitytoolkit.googleapis.com/v1/...`); without it the route is a 404.
 */
import { expect, type Page } from '@playwright/test';

const EMULATOR = process.env.E2E_FIREBASE_EMULATOR ?? 'http://127.0.0.1:9099';
const PROJECT = process.env.E2E_FIREBASE_EMULATOR_PROJECT ?? 'demo-no-project';

export const postToEmulator = (method: string, body: object): Promise<Response> =>
  fetch(`${EMULATOR}/identitytoolkit.googleapis.com/v1/accounts:${method}?key=any`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });

export async function createEmulatorAccount(email: string, password: string): Promise<{ idToken: string; localId: string }> {
  const res = await postToEmulator('signUp', { email, password, returnSecureToken: true });
  expect(res.ok, `emulator refused the account ${email}`).toBe(true);
  return (await res.json()) as { idToken: string; localId: string };
}

/** The codes the emulator generated for this email: what the link of the email would carry. */
export async function emulatorCodes(email: string, requestType: 'PASSWORD_RESET' | 'VERIFY_EMAIL'): Promise<string[]> {
  const res = await fetch(`${EMULATOR}/emulator/v1/projects/${PROJECT}/oobCodes`);
  expect(res.ok, 'emulator oobCodes endpoint unavailable').toBe(true);
  const { oobCodes } = (await res.json()) as { oobCodes: { email: string; requestType: string; oobCode: string }[] };
  return oobCodes.filter((c) => c.email === email && c.requestType === requestType).map((c) => c.oobCode);
}

/** Sends the browser's Identity Toolkit and Secure Token calls to the emulator; the response is the emulator's own. */
export async function routeToEmulator(page: Page): Promise<{ sendOobCode: () => number }> {
  let sendOobCode = 0;
  for (const host of ['identitytoolkit', 'securetoken']) {
    await page.route(`**/${host}.googleapis.com/**`, async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname.includes('sendOobCode')) sendOobCode += 1;
      await route.fulfill({ response: await route.fetch({ url: `${EMULATOR}/${url.hostname}${url.pathname}${url.search}` }) });
    });
  }
  return { sendOobCode: () => sendOobCode };
}
