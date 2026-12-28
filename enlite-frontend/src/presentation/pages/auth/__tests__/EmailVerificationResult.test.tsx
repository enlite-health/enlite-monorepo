import { StrictMode } from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { AuthActionPage } from '../AuthActionPage';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@presentation/components/organisms/AuthNavbar', () => ({ AuthNavbar: () => <nav /> }));

const auth = vi.hoisted(() => ({
  currentUser: null as null | { emailVerified: boolean; reload: () => Promise<void> },
  authStateReady: () => Promise.resolve(),
}));
vi.mock('@infrastructure/config/firebase', () => ({ getFirebaseAuth: () => auth }));

const fb = vi.hoisted(() => ({ applyActionCode: vi.fn(), getIdToken: vi.fn() }));
vi.mock('firebase/auth', async (original) => ({ ...(await original<typeof import('firebase/auth')>()), ...fb }));

const deadCode = Object.assign(new Error('bad'), { code: 'auth/invalid-action-code' });
const clickVerify = async () => fireEvent.click(await screen.findByText('auth.action.verifyEmailButton'));

function open(search: string) {
  return render(
    <StrictMode>
      <MemoryRouter initialEntries={[`/auth/action?${search}`]}>
        <Routes>
          <Route path="/auth/action" element={<AuthActionPage />} />
          <Route path="/login" element={<p>login-page</p>} />
        </Routes>
      </MemoryRouter>
    </StrictMode>,
  );
}

describe('/auth/action?mode=verifyEmail', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    auth.currentUser = null;
    fb.getIdToken.mockResolvedValue('token');
  });

  it('applies the code once, refreshes the session token and continues to /login', async () => {
    fb.applyActionCode.mockResolvedValue(undefined);
    const user = { emailVerified: true, reload: vi.fn().mockResolvedValue(undefined) };
    auth.currentUser = user;
    open('mode=verifyEmail&oobCode=abc');
    await clickVerify();
    fireEvent.click(await screen.findByText('auth.action.emailVerifiedContinue'));
    expect(await screen.findByText('login-page')).toBeTruthy();
    expect(fb.applyActionCode).toHaveBeenCalledTimes(1);
    expect(fb.applyActionCode).toHaveBeenCalledWith(auth, 'abc');
    expect(fb.getIdToken).toHaveBeenCalledWith(user, true);
  });

  it('opening the link redeems nothing: only the click does (email scanners prefetch links)', async () => {
    open('mode=verifyEmail&oobCode=abc');
    expect(await screen.findByText('auth.action.verifyEmailButton')).toBeTruthy();
    expect(fb.applyActionCode).not.toHaveBeenCalled();
  });

  it('a network failure keeps the button so the person can retry the same link', async () => {
    fb.applyActionCode.mockRejectedValueOnce(Object.assign(new Error('net'), { code: 'auth/network-request-failed' })).mockResolvedValueOnce(undefined);
    open('mode=verifyEmail&oobCode=abc');
    await clickVerify();
    expect(await screen.findByRole('alert')).toBeTruthy();
    await clickVerify();
    expect(await screen.findByText('auth.action.emailVerified')).toBeTruthy();
  });

  it('succeeds with no session (link opened on another device)', async () => {
    fb.applyActionCode.mockResolvedValue(undefined);
    open('mode=verifyEmail&oobCode=abc');
    await clickVerify();
    expect(await screen.findByText('auth.action.emailVerified')).toBeTruthy();
  });

  it('a used code still succeeds when the session email is verified', async () => {
    fb.applyActionCode.mockRejectedValue(deadCode);
    auth.currentUser = { emailVerified: true, reload: () => Promise.resolve() };
    open('mode=verifyEmail&oobCode=used');
    await clickVerify();
    expect(await screen.findByText('auth.action.emailVerified')).toBeTruthy();
  });

  it('an invalid code shows the error, and "back" goes to /login without next=/admin', async () => {
    fb.applyActionCode.mockRejectedValue(deadCode);
    const location = { href: '' };
    vi.stubGlobal('location', location);
    open('mode=verifyEmail&oobCode=bad');
    await clickVerify();
    expect(await screen.findByText('auth.action.verifyLinkInvalidDesc')).toBeTruthy();
    fireEvent.click(screen.getByText('auth.action.backToLogin'));
    expect(location.href).toBe('/login');
    vi.unstubAllGlobals();
  });

  it('a link with no code never calls Firebase', async () => {
    open('mode=verifyEmail');
    expect(await screen.findByText('auth.action.linkInvalid')).toBeTruthy();
    expect(fb.applyActionCode).not.toHaveBeenCalled();
  });
});
