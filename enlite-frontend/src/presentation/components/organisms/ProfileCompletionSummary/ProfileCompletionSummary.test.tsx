/**
 * ProfileCompletionSummary.test.tsx
 *
 * Fecha a cobertura do arquivo (D200.12 — arquivo no diff da Fase 2 de
 * postulacao-documento-pendente, régua é 100% do ARQUIVO INTEIRO, não só
 * das linhas que esta fase escreveu). `.navigate.test.tsx` cobre o CTA "Ver
 * vacantes"; `.completeness.test.tsx` cobre o AND registro×documentos. Este
 * arquivo cobre o resto: interações (fechar, clicar numa aba pendente),
 * erro no fetch (com e sem cancelamento por unmount) e a lista de campos
 * (tokens do servidor → destino exato).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import { makeWorkerProgress } from '../../../../test/workerProgressFixtures';
import type { WorkerProgressResponse } from '@infrastructure/http/WorkerApiService';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    // `{ count }` is rendered as `key:count` so a test can read the "Te faltan N" the person sees.
    t: (key: string, d?: string | { defaultValue?: string; count?: number }) =>
      typeof d === 'object' && d?.count !== undefined ? `${key}:${d.count}` : (typeof d === 'string' ? d : d?.defaultValue) ?? key,
  }),
}));

const mockNavigate = vi.fn();
vi.mock('react-router-dom', () => ({
  useNavigate: () => mockNavigate,
}));

// Registro sempre "conhecido mas incompleto" por padrão aqui — cada teste
// decide via o próprio `workerData` (missingFields) o que realmente importa
// pra `pendingTabs`; o hook só precisa não travar o render.
vi.mock('@presentation/hooks/useWorkerProfileProgress', () => ({
  useWorkerProfileProgress: () => ({
    progress: { overallPercentage: 0, sections: [] },
    isComplete: false,
  }),
}));

const mockGetProgress = vi.fn();
const mockGetAvailability = vi.fn();
vi.mock('@presentation/hooks/useWorkerApi', () => ({
  useWorkerApi: () => ({ getProgress: mockGetProgress, getAvailability: mockGetAvailability }),
}));

const mockGetDocuments = vi.fn();
vi.mock('@infrastructure/http/DocumentApiService', () => ({
  DocumentApiService: { getDocuments: (...args: unknown[]) => mockGetDocuments(...args) },
}));

import { ProfileCompletionSummary } from './ProfileCompletionSummary';

/** Promise controlável de fora — pra testar as duas metades do guard `cancelled`. */
function deferred<T>(): { promise: Promise<T>; resolve: (v: T) => void; reject: (e: unknown) => void } {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('ProfileCompletionSummary — fechar', () => {
  it('botão X (summary-close) chama onClose', async () => {
    mockGetProgress.mockResolvedValue(makeWorkerProgress({ missingFields: ['phone'] }));
    mockGetAvailability.mockResolvedValue([]);
    mockGetDocuments.mockResolvedValue({});
    const onClose = vi.fn();

    render(<ProfileCompletionSummary onClose={onClose} onGoToTab={vi.fn()} />);
    await waitFor(() => screen.getByTestId('summary-pending'));

    fireEvent.click(screen.getByTestId('summary-close'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('clicar no fundo (overlay) chama onClose', async () => {
    mockGetProgress.mockResolvedValue(makeWorkerProgress({ missingFields: ['phone'] }));
    mockGetAvailability.mockResolvedValue([]);
    mockGetDocuments.mockResolvedValue({});
    const onClose = vi.fn();

    render(<ProfileCompletionSummary onClose={onClose} onGoToTab={vi.fn()} />);
    await waitFor(() => screen.getByTestId('summary-pending'));

    fireEvent.click(screen.getByTestId('profile-completion-summary'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('clicar DENTRO do card (conteúdo) NÃO chama onClose — stopPropagation', async () => {
    mockGetProgress.mockResolvedValue(makeWorkerProgress({ missingFields: ['phone'] }));
    mockGetAvailability.mockResolvedValue([]);
    mockGetDocuments.mockResolvedValue({});
    const onClose = vi.fn();

    render(<ProfileCompletionSummary onClose={onClose} onGoToTab={vi.fn()} />);
    await waitFor(() => screen.getByTestId('summary-pending'));

    // The "Te faltan N" title (131 F14 replaced "Te falta completar:") sits inside the inner card (the one with stopPropagation).
    fireEvent.click(screen.getByTestId('summary-pending-title'));
    expect(onClose).not.toHaveBeenCalled();
  });

  it('botão "Seguir editando" chama onClose', async () => {
    mockGetProgress.mockResolvedValue(makeWorkerProgress({ missingFields: ['phone'] }));
    mockGetAvailability.mockResolvedValue([]);
    mockGetDocuments.mockResolvedValue({});
    const onClose = vi.fn();

    render(<ProfileCompletionSummary onClose={onClose} onGoToTab={vi.fn()} />);
    await waitFor(() => screen.getByTestId('summary-keep-editing'));

    fireEvent.click(screen.getByTestId('summary-keep-editing'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe('ProfileCompletionSummary — the list shows the server tokens, grouped by destination', () => {
  it('documents-only pending → one item in the list, click goes to the documents tab with the exact slot', async () => {
    mockGetProgress.mockResolvedValue(makeWorkerProgress({ missingFields: ['doc_criminal_record'] }));
    mockGetAvailability.mockResolvedValue([]);

    const onClose = vi.fn();
    render(<ProfileCompletionSummary onClose={onClose} onGoToTab={vi.fn()} />);
    const list = await screen.findByTestId('incomplete-modal-pending-list');

    const buttons = list.querySelectorAll('button');
    expect(buttons).toHaveLength(1);
    fireEvent.click(buttons[0]);
    expect(mockNavigate).toHaveBeenCalledWith('/worker/profile?tab=documents&focus=criminal_record');
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('registration tokens pending → one item per token, address without focus', async () => {
    mockGetProgress.mockResolvedValue(makeWorkerProgress({ missingFields: ['phone', 'worker_service_areas', 'worker_availability'] }));
    mockGetAvailability.mockResolvedValue([]);

    render(<ProfileCompletionSummary onClose={vi.fn()} onGoToTab={vi.fn()} />);
    const list = await screen.findByTestId('incomplete-modal-pending-list');

    const buttons = list.querySelectorAll('button');
    expect(buttons).toHaveLength(3);
    fireEvent.click(buttons[1]);
    expect(mockNavigate).toHaveBeenCalledWith('/worker/profile?tab=address');
  });

  it("'phone_unverified' is not in the list (it has its own row with the verify button)", async () => {
    mockGetProgress.mockResolvedValue(makeWorkerProgress({ missingFields: ['phone_unverified'] }));
    mockGetAvailability.mockResolvedValue([]);

    render(<ProfileCompletionSummary onClose={vi.fn()} onGoToTab={vi.fn()} />);

    await screen.findByTestId('summary-phone-step');
    expect(screen.queryByTestId('incomplete-modal-pending-list')).not.toBeInTheDocument();
  });
});

describe('ProfileCompletionSummary — availability presente (ramo `length > 0` do slots)', () => {
  it('getAvailability devolve slots → workerData.availability vira { slots }, sem crash', async () => {
    mockGetProgress.mockResolvedValue(makeWorkerProgress({ missingFields: ['phone'] }));
    mockGetAvailability.mockResolvedValue([{ day: 'monday', start: '09:00', end: '17:00' }]);
    mockGetDocuments.mockResolvedValue({});

    render(<ProfileCompletionSummary onClose={vi.fn()} onGoToTab={vi.fn()} />);

    await waitFor(() => screen.getByTestId('summary-pending'));
    // Não afirma NADA sobre o CONTEÚDO de availability na tela (este resumo
    // não renderiza slots) — só prova que o ramo `length > 0` roda sem
    // quebrar o componente.
    expect(screen.getByTestId('incomplete-modal-pending-list')).toBeInTheDocument();
  });
});

describe('ProfileCompletionSummary — erro no fetch (linha 81 do catch)', () => {
  it('getProgress rejeita (sem unmount) → workerData vira null, tela de pendências vazia, sem crash', async () => {
    mockGetProgress.mockRejectedValue(new Error('network down'));
    mockGetAvailability.mockResolvedValue([]);
    mockGetDocuments.mockResolvedValue({});

    render(<ProfileCompletionSummary onClose={vi.fn()} onGoToTab={vi.fn()} />);

    await waitFor(() => screen.getByTestId('summary-pending'));
    // workerData null → verdict unknown: message, no list, never the congratulations
    expect(screen.getByTestId('summary-unknown')).toBeInTheDocument();
    expect(screen.queryByTestId('incomplete-modal-pending-list')).not.toBeInTheDocument();
    expect(screen.queryByTestId('summary-complete')).not.toBeInTheDocument();
  });

  it('unmount ANTES do erro chegar → o guard `cancelled` impede setWorkerData/setIsLoading pós-unmount (sem warning de "update on unmounted")', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const d = deferred<never>();
    mockGetProgress.mockReturnValue(d.promise);
    mockGetAvailability.mockResolvedValue([]);
    mockGetDocuments.mockResolvedValue({});

    const { unmount } = render(<ProfileCompletionSummary onClose={vi.fn()} onGoToTab={vi.fn()} />);
    unmount();
    d.reject(new Error('too late, already unmounted'));

    // Dá um tick pra microtask do catch/finally rodar.
    await new Promise((r) => setTimeout(r, 0));

    const updateOnUnmountedWarning = errorSpy.mock.calls.some((call) =>
      String(call[0]).includes('unmounted component'),
    );
    expect(updateOnUnmountedWarning).toBe(false);
    errorSpy.mockRestore();
  });

  it('unmount ANTES do sucesso chegar → o guard `cancelled` impede setWorkerData/setDocumentsData pós-unmount', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const d = deferred<WorkerProgressResponse>();
    mockGetProgress.mockReturnValue(d.promise);
    mockGetAvailability.mockResolvedValue([]);
    mockGetDocuments.mockResolvedValue({});

    const { unmount } = render(<ProfileCompletionSummary onClose={vi.fn()} onGoToTab={vi.fn()} />);
    unmount();
    d.resolve(makeWorkerProgress({ missingFields: [] }));

    await new Promise((r) => setTimeout(r, 0));

    const updateOnUnmountedWarning = errorSpy.mock.calls.some((call) =>
      String(call[0]).includes('unmounted component'),
    );
    expect(updateOnUnmountedWarning).toBe(false);
    errorSpy.mockRestore();
  });
});

// 131 F14/F15: the summary uses the same model as the home and is an accessible dialog.
describe('ProfileCompletionSummary — same model as the home (F14)', () => {
  it('same missingFields as the home → same "Te faltan N" (rows, not tokens) and no percentage', async () => {
    // 3 tokens → 2 rows (general + documents): the home title counts rows.
    mockGetProgress.mockResolvedValue(makeWorkerProgress({ missingFields: ['phone', 'first_name', 'doc_criminal_record'] }));
    mockGetAvailability.mockResolvedValue([]);

    const { container } = render(<ProfileCompletionSummary onClose={vi.fn()} onGoToTab={vi.fn()} />);
    await screen.findByTestId('summary-pending');

    expect(container.textContent).not.toMatch(/\d+\s*%/);
    expect(container.textContent).not.toMatch(/\(\d+\/\d+\)/);
    expect(screen.queryByText('profile.pendingTasks.title:2')).toBeInTheDocument();
  });
});

describe('ProfileCompletionSummary — accessible dialog (F15)', () => {
  it('has role="dialog" named by its title', async () => {
    mockGetProgress.mockResolvedValue(makeWorkerProgress({ missingFields: ['phone'] }));
    mockGetAvailability.mockResolvedValue([]);

    render(<ProfileCompletionSummary onClose={vi.fn()} onGoToTab={vi.fn()} />);
    await screen.findByTestId('summary-pending');

    expect(screen.getByRole('dialog', { name: 'Resumen de tu registro' })).toBeInTheDocument();
  });

  it('Escape calls onClose', async () => {
    mockGetProgress.mockResolvedValue(makeWorkerProgress({ missingFields: ['phone'] }));
    mockGetAvailability.mockResolvedValue([]);
    const onClose = vi.fn();

    render(<ProfileCompletionSummary onClose={onClose} onGoToTab={vi.fn()} />);
    await screen.findByTestId('summary-pending');

    fireEvent.keyDown(screen.getByTestId('profile-completion-summary'), { key: 'Escape', code: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('the complete branch also has "Seguir editando"', async () => {
    mockGetProgress.mockResolvedValue(makeWorkerProgress({ missingFields: [] }));
    mockGetAvailability.mockResolvedValue([]);

    render(<ProfileCompletionSummary onClose={vi.fn()} onGoToTab={vi.fn()} />);
    await screen.findByTestId('summary-complete');

    expect(screen.getByTestId('summary-keep-editing')).toBeInTheDocument();
  });
});
