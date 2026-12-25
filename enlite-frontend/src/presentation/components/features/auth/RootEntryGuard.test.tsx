/**
 * RootEntryGuard.test.tsx — spec 120: a marca de entrada pela raiz não sobrevive a uma saída para fora de `/` + fluxo de login.
 * Cenário do gate: entrada em `/` → login → staff vai a /admin → depois navega a `/` (logo) → NÃO redireciona.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import { MemoryRouter, Routes, Route, Link, Navigate, useNavigate } from 'react-router-dom';
import { RootEntryGuard } from './RootEntryGuard';
import { isRootEntryFlowPath } from '@presentation/utils/rootEntryFlow';
import { RoleBasedHome } from '@presentation/pages/home/RoleBasedHome';
import { isRootEntryPending, setRootEntryForTest } from '@infrastructure/navigation/rootEntry';

vi.mock('@presentation/pages/home/WorkerHome', () => ({ WorkerHome: () => <div data-testid="worker-home" /> }));

const mockGetProgress = vi.fn();
vi.mock('@presentation/hooks/useWorkerApi', () => ({ useWorkerApi: () => ({ getProgress: mockGetProgress }) }));
vi.mock('@infrastructure/http/WorkerOpenPrescreeningApiService', () => ({
  WorkerOpenPrescreeningApiService: { getOpenJobPostingId: async () => null },
}));

// Visitante deslogada: `/` leva a /login (RoleBasedHome nunca decide); o login escolhe o destino pelo tipo da conta.
function Login({ to }: { to: string }) {
  const navigate = useNavigate();
  return <button data-testid="do-login" onClick={() => navigate(to, { replace: true })}>entrar</button>;
}

function renderApp(loginDestination: string) {
  let authenticated = false;
  const Root = () => (authenticated ? <RoleBasedHome /> : <Navigate to="/login" replace />);
  const utils = render(
    <MemoryRouter initialEntries={['/']}>
      <RootEntryGuard />
      <Link to="/" data-testid="logo">logo</Link>
      <Routes>
        <Route path="/" element={<Root />} />
        <Route path="/login" element={<Login to={loginDestination} />} />
        <Route path="/admin" element={<div data-testid="admin" />} />
        <Route path="/worker/profile" element={<div data-testid="documents-page" />} />
      </Routes>
    </MemoryRouter>,
  );
  return { ...utils, login: () => { authenticated = true; fireEvent.click(screen.getByTestId('do-login')); } };
}

beforeEach(() => {
  vi.clearAllMocks();
  setRootEntryForTest(true);
  mockGetProgress.mockResolvedValue({ missingFields: ['doc_identity_document'] });
});

describe('RootEntryGuard', () => {
  it('entrada em `/` → login → STAFF vai a /admin → logo (`/`) depois: NÃO redireciona (marca desarmada)', async () => {
    const { login } = renderApp('/admin');
    await screen.findByTestId('do-login');
    expect(isRootEntryPending()).toBe(true); // /login ainda é fluxo de entrada
    login();
    await screen.findByTestId('admin');
    expect(isRootEntryPending()).toBe(false);
    fireEvent.click(screen.getByTestId('logo'));
    await waitFor(() => expect(screen.getByTestId('worker-home')).toBeTruthy());
    expect(mockGetProgress).not.toHaveBeenCalled();
  });

  it('controle: entrada em `/` → login → prestadora volta a `/` → o destino da entrada AINDA vale (link → login → destino)', async () => {
    const { login } = renderApp('/');
    await screen.findByTestId('do-login');
    login();
    await waitFor(() => expect(screen.getByTestId('documents-page')).toBeTruthy());
    expect(mockGetProgress).toHaveBeenCalledTimes(1);
  });

  it('isRootEntryFlowPath: `/`, login, cadastro, verificação e /auth/* são fluxo; o resto não', () => {
    for (const p of ['/', '/login', '/register', '/complete-whatsapp', '/forgot-password', '/cuenta/verificacion', '/auth/action']) {
      expect(isRootEntryFlowPath(p), p).toBe(true);
    }
    for (const p of ['/admin', '/admin/users', '/worker/profile', '/vacantes/1/prescreening', '/authority']) {
      expect(isRootEntryFlowPath(p), p).toBe(false);
    }
  });
});
