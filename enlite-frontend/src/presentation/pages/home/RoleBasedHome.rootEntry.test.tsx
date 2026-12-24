/**
 * RoleBasedHome.rootEntry.test.tsx — spec 120: a raiz `/` só redireciona na ENTRADA (carga do documento em `/`).
 * Documento pendente → /worker/profile?tab=documents · senão questionário aberto → /vacantes/:id/prescreening · senão home.
 * Navegação interna de volta a `/` (Link) abre a home, mesmo com a pendência. Sem texto renderizado (destinos são stubs com testid).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import { MemoryRouter, Routes, Route, Link, useLocation } from 'react-router-dom';
import { RoleBasedHome } from './RoleBasedHome';
import { setRootEntryForTest } from '@infrastructure/navigation/rootEntry';

vi.mock('./WorkerHome', () => ({ WorkerHome: () => <div data-testid="worker-home" /> }));

const mockGetProgress = vi.fn();
vi.mock('@presentation/hooks/useWorkerApi', () => ({ useWorkerApi: () => ({ getProgress: mockGetProgress }) }));

const mockGetOpen = vi.fn();
vi.mock('@infrastructure/http/WorkerOpenPrescreeningApiService', () => ({
  WorkerOpenPrescreeningApiService: { getOpenJobPostingId: () => mockGetOpen() },
}));

const JOB = '3f2c1a9e-5b7d-4c8e-9a1b-2d3e4f5a6b7c';

function Where() {
  const loc = useLocation();
  return <div data-testid="where">{loc.pathname + loc.search}</div>;
}

function renderApp() {
  return render(
    <MemoryRouter initialEntries={['/']}>
      <Where />
      <Link to="/outra" data-testid="to-outra">outra</Link>
      <Routes>
        <Route path="/" element={<RoleBasedHome />} />
        <Route path="/outra" element={<Link to="/" data-testid="to-raiz">raiz</Link>} />
        <Route path="/worker/profile" element={<div data-testid="documents-page" />} />
        <Route path="/vacantes/:id/prescreening" element={<div data-testid="chat-page" />} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  setRootEntryForTest(true);
  mockGetProgress.mockResolvedValue({ missingFields: [] });
  mockGetOpen.mockResolvedValue(null);
});

describe('raiz como ENTRADA', () => {
  it('documento pendente → /worker/profile?tab=documents (doc_<tipo>, unvalidated_<tipo> e worker_documents)', async () => {
    for (const token of ['doc_identity_document', 'unvalidated_criminal_record', 'worker_documents']) {
      setRootEntryForTest(true);
      // 131 F07: só documentos desviam para Documentos (pendência mista cai na home).
      mockGetProgress.mockResolvedValue({ missingFields: [token] });
      const { unmount } = renderApp();
      await waitFor(() => expect(screen.getByTestId('documents-page')).toBeTruthy());
      expect(screen.getByTestId('where').textContent).toBe('/worker/profile?tab=documents');
      unmount();
    }
  });

  it('documento pendente VENCE o questionário aberto (a vaga nem é consultada)', async () => {
    mockGetProgress.mockResolvedValue({ missingFields: ['doc_resume_cv'] });
    mockGetOpen.mockResolvedValue(JOB);
    renderApp();
    await waitFor(() => expect(screen.getByTestId('documents-page')).toBeTruthy());
    expect(mockGetOpen).not.toHaveBeenCalled();
  });

  it('sem documento pendente e com questionário aberto → /vacantes/<id>/prescreening', async () => {
    mockGetOpen.mockResolvedValue(JOB);
    renderApp();
    await waitFor(() => expect(screen.getByTestId('chat-page')).toBeTruthy());
    expect(screen.getByTestId('where').textContent).toBe(`/vacantes/${JOB}/prescreening`);
  });

  it('pendência que não é documento (ex.: first_name) + questionário aberto → questionário (documentos é só para documento)', async () => {
    mockGetProgress.mockResolvedValue({ missingFields: ['first_name'] });
    mockGetOpen.mockResolvedValue(JOB);
    renderApp();
    await waitFor(() => expect(screen.getByTestId('chat-page')).toBeTruthy());
  });

  it('nada pendente e nenhum questionário aberto → home normal', async () => {
    renderApp();
    await waitFor(() => expect(screen.getByTestId('worker-home')).toBeTruthy());
    expect(screen.getByTestId('where').textContent).toBe('/');
  });

  it('missingFields null ("não apurei") → home, sem consultar o questionário', async () => {
    mockGetProgress.mockResolvedValue({ missingFields: null });
    mockGetOpen.mockResolvedValue(JOB);
    renderApp();
    await waitFor(() => expect(screen.getByTestId('worker-home')).toBeTruthy());
    expect(mockGetOpen).not.toHaveBeenCalled();
  });

  it('falha da rota do questionário → home, sem quebrar', async () => {
    mockGetOpen.mockRejectedValue(new Error('HTTP_500'));
    renderApp();
    await waitFor(() => expect(screen.getByTestId('worker-home')).toBeTruthy());
  });

  it('falha de /me → home, sem quebrar', async () => {
    mockGetProgress.mockRejectedValue(new Error('HTTP_500'));
    renderApp();
    await waitFor(() => expect(screen.getByTestId('worker-home')).toBeTruthy());
  });
});

describe('raiz como navegação INTERNA', () => {
  it('não é entrada (marca desarmada): home mesmo com documento pendente e questionário aberto, sem nenhuma chamada', async () => {
    setRootEntryForTest(false);
    mockGetProgress.mockResolvedValue({ missingFields: ['doc_identity_document'] });
    mockGetOpen.mockResolvedValue(JOB);
    renderApp();
    expect(screen.getByTestId('worker-home')).toBeTruthy();
    expect(mockGetProgress).not.toHaveBeenCalled();
    expect(mockGetOpen).not.toHaveBeenCalled();
  });

  it('entrou pela raiz (home), foi a outra tela e VOLTOU a `/` pelo link: home de novo, mesmo com pendência nova', async () => {
    renderApp();
    await waitFor(() => expect(screen.getByTestId('worker-home')).toBeTruthy());
    mockGetProgress.mockResolvedValue({ missingFields: ['doc_identity_document'] });
    fireEvent.click(screen.getByTestId('to-outra'));
    fireEvent.click(await screen.findByTestId('to-raiz'));
    await waitFor(() => expect(screen.getByTestId('worker-home')).toBeTruthy());
    expect(screen.getByTestId('where').textContent).toBe('/');
    expect(mockGetProgress).toHaveBeenCalledTimes(1);
  });

  it('entrada com documento pendente leva aos documentos UMA vez: voltar a `/` pelo link abre a home', async () => {
    mockGetProgress.mockResolvedValue({ missingFields: ['doc_identity_document'] });
    render(
      <MemoryRouter initialEntries={['/']}>
        <Where />
        <Link to="/" data-testid="logo">logo</Link>
        <Routes>
          <Route path="/" element={<RoleBasedHome />} />
          <Route path="/worker/profile" element={<div data-testid="documents-page" />} />
        </Routes>
      </MemoryRouter>,
    );
    await waitFor(() => expect(screen.getByTestId('documents-page')).toBeTruthy());
    fireEvent.click(screen.getByTestId('logo'));
    await waitFor(() => expect(screen.getByTestId('worker-home')).toBeTruthy());
    expect(screen.getByTestId('where').textContent).toBe('/');
  });
});
