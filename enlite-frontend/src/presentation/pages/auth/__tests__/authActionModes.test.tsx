/**
 * Every Firebase email we can send lands on `/auth/action` (one URL for the whole project). This test reads the
 * sources of the web app and the backend, finds which emails they can trigger, and requires the page to handle each
 * one. Adding a sender without its landing fails here instead of in front of a provider.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { AuthActionPage } from '../AuthActionPage';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@presentation/components/organisms/AuthNavbar', () => ({ AuthNavbar: () => <nav /> }));

const MODE_BY_SENDER: Record<string, string> = {
  sendPasswordResetEmail: 'resetPassword',
  generatePasswordResetLink: 'resetPassword',
  sendEmailVerification: 'verifyEmail',
  generateEmailVerificationLink: 'verifyEmail',
  verifyBeforeUpdateEmail: 'verifyAndChangeEmail',
  generateVerifyAndChangeEmailLink: 'verifyAndChangeEmail',
  updateEmail: 'recoverEmail',
  sendSignInLinkToEmail: 'signIn',
  generateSignInWithEmailLink: 'signIn',
  multiFactor: 'revertSecondFactorAddition',
};

const REPO = resolve(__dirname, '../../../../../..');

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    if (e.isDirectory()) return e.name === '__tests__' ? [] : sources(join(dir, e.name));
    return /\.tsx?$/.test(e.name) && !/\.test\./.test(e.name) ? [join(dir, e.name)] : [];
  });
}

function modesWeSend(): string[] {
  const code = ['enlite-frontend/src', 'worker-functions/src'].flatMap((d) => sources(join(REPO, d))).map((f) => readFileSync(f, 'utf8')).join('\n');
  const used = Object.keys(MODE_BY_SENDER).filter((fn) => new RegExp(`\\b${fn}\\(`).test(code));
  return [...new Set(used.map((fn) => MODE_BY_SENDER[fn]))].sort();
}

function showsUnsupported(mode: string): boolean {
  render(<MemoryRouter initialEntries={[`/auth/action?mode=${mode}`]}><AuthActionPage /></MemoryRouter>);
  return screen.queryByText('auth.action.unsupportedMode') !== null;
}

describe('/auth/action handles every email the platform sends', () => {
  afterEach(cleanup);

  it('the scan sees the senders that exist today', () => {
    expect(modesWeSend()).toEqual(expect.arrayContaining(['resetPassword', 'verifyEmail']));
  });

  it('the probe recognizes a mode the page does not handle', () => {
    expect(showsUnsupported('anything-else')).toBe(true);
  });

  it.each(modesWeSend())('mode %s has a landing', (mode) => {
    expect(showsUnsupported(mode)).toBe(false);
  });
});
