/**
 * spec 130: the summary modal decides "complete" only from the server's
 * `missingFields` (registrationVerdict) and never fetches documents.
 */
import { describe, it, expect, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';

const mockGetProgress = vi.hoisted(() => vi.fn());

vi.mock('react-router-dom', () => ({
  useNavigate: () => vi.fn(),
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (_key: string, defaultValue?: string) => defaultValue ?? _key,
  }),
}));

// Registro SEMPRE completo (hook novo, Fase 2 — só sabe de registro).
// `progress` precisa da FORMA real (WorkerProfileProgress: overallPercentage
// + sections[]) — `ProfileCompletionCard` (renderizado no ramo "pendente")
// itera `progress.sections`, e um mock raso (`progress: 100`) quebra assim
// que esse ramo é exercido pela primeira vez.
vi.mock('@presentation/hooks/useWorkerProfileProgress', () => ({
  useWorkerProfileProgress: () => ({
    progress: { overallPercentage: 100, sections: [] },
    isComplete: true,
  }),
}));

vi.mock('@presentation/hooks/useWorkerApi', () => ({
  useWorkerApi: () => ({
    getProgress: mockGetProgress,
    getAvailability: vi.fn().mockResolvedValue([]),
  }),
}));


import { makeWorkerProgress } from '../../../../test/workerProgressFixtures';
import { ProfileCompletionSummary } from './ProfileCompletionSummary';

describe('ProfileCompletionSummary — completeness comes from missingFields', () => {
  it("server says ['doc_criminal_record'] → PENDING screen with the documents row, not the congratulations", async () => {
    mockGetProgress.mockResolvedValue(makeWorkerProgress({ missingFields: ['doc_criminal_record'] }));

    render(<ProfileCompletionSummary onClose={vi.fn()} onGoToTab={vi.fn()} />);

    await waitFor(() => expect(screen.getByTestId('summary-pending')).toBeInTheDocument());
    expect(screen.getByTestId('summary-pending-documents')).toBeInTheDocument();
    expect(screen.queryByTestId('summary-complete')).not.toBeInTheDocument();
    expect(screen.queryByTestId('summary-view-vacancies')).not.toBeInTheDocument();
    // registration part is complete here: no registration percentage may be shown
    expect(screen.queryByText('100%')).not.toBeInTheDocument();
  });

  it('server says [] → congratulations screen, with no documents fetch', async () => {
    mockGetProgress.mockResolvedValue(makeWorkerProgress({ missingFields: [] }));

    render(<ProfileCompletionSummary onClose={vi.fn()} onGoToTab={vi.fn()} />);

    await waitFor(() => expect(screen.getByTestId('summary-complete')).toBeInTheDocument());
    expect(screen.queryByTestId('summary-pending')).not.toBeInTheDocument();
  });

  it('server says null (unknown) → never the congratulations', async () => {
    mockGetProgress.mockResolvedValue(makeWorkerProgress({ missingFields: null as unknown as string[] }));

    render(<ProfileCompletionSummary onClose={vi.fn()} onGoToTab={vi.fn()} />);

    await waitFor(() => expect(screen.getByTestId('summary-pending')).toBeInTheDocument());
    expect(screen.queryByTestId('summary-complete')).not.toBeInTheDocument();
  });
});
