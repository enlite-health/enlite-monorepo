/** Sign-in through the screen with real typing. The password lives only in this process's memory. */
import { execFileSync } from 'node:child_process';
import { expect, test, type Page } from '@playwright/test';
import { digitar } from '../helpers/pti-lista-sinais';
import { signInThroughScreen } from '../helpers/screen-login';

/** QA account `qa.<role>@enlite.test`, password in the stage secret `qa-stg-<role>-password` (bin/stg-conta-qa.py). */
export type Role = '018-com-servicos' | 'recruiter';

const password = (role: Role): string =>
  execFileSync(
    'gcloud',
    ['secrets', 'versions', 'access', 'latest', `--secret=qa-stg-${role}-password`, '--project=enlite-stg'],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
  ).trim();

export async function login(page: Page, role: Role): Promise<void> {
  expect(test.info().project.use.trace, 'a trace would store the password').toBe('off');
  await signInThroughScreen(page, {
    path: '/login?next=%2Fadmin',
    email: `qa.${role}@enlite.test`,
    password: password(role),
    timeout: 60_000,
    // The read-back compares a boolean, so a mismatch never prints the value.
    type: async (field, value) => expect((await digitar(page, field, value, { limpar: true })) === value, 'typed read-back').toBe(true),
  });
}
