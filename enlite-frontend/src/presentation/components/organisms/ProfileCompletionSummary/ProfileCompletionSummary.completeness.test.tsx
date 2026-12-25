/**
 * spec 130: the summary modal decides "complete" only from the server's
 * `missingFields` (registrationVerdict) and never fetches documents.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';

const mockGetProgress = vi.hoisted(() => vi.fn());
// stable identity: a fresh vi.fn() per render re-triggers the component's fetch effect forever
const mockGetAvailability = vi.hoisted(() => vi.fn());

const mockNavigate = vi.hoisted(() => vi.fn());

vi.mock('react-router-dom', () => ({
  useNavigate: () => mockNavigate,
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, d?: string | { defaultValue?: string }) =>
      (typeof d === 'string' ? d : d?.defaultValue) ?? key,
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
    getAvailability: mockGetAvailability,
  }),
}));


import { makeWorkerProgress } from '../../../../test/workerProgressFixtures';
import { ProfileCompletionSummary } from './ProfileCompletionSummary';

describe('ProfileCompletionSummary — completeness comes from missingFields', () => {
  beforeEach(() => {
    mockGetAvailability.mockResolvedValue([]);
  });

  it("server says ['doc_criminal_record'] → PENDING screen with the documents row, not the congratulations", async () => {
    mockGetProgress.mockResolvedValue(makeWorkerProgress({ missingFields: ['doc_criminal_record'] }));

    render(<ProfileCompletionSummary onClose={vi.fn()} onGoToTab={vi.fn()} />);

    await waitFor(() => expect(screen.getByTestId('summary-pending')).toBeInTheDocument());
    expect(screen.getByTestId('incomplete-modal-pending-list')).toBeInTheDocument();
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
    expect(screen.queryByTestId('incomplete-modal-pending-list')).not.toBeInTheDocument();
  });

  it("server says ['experience_types'] → list with 1 item, masked, and no congratulations", async () => {
    mockGetProgress.mockResolvedValue(makeWorkerProgress({ missingFields: ['experience_types'] }));

    render(<ProfileCompletionSummary onClose={vi.fn()} onGoToTab={vi.fn()} />);

    const list = await screen.findByTestId('incomplete-modal-pending-list');
    expect(list.querySelectorAll('button')).toHaveLength(1);
    expect(screen.getByTestId('summary-missing-fields')).toHaveAttribute('data-clarity-mask', 'True');
    expect(screen.queryByTestId('summary-complete')).not.toBeInTheDocument();
  });

  it('clicking the field closes the modal and navigates to the exact field', async () => {
    mockNavigate.mockClear();
    const onClose = vi.fn();
    mockGetProgress.mockResolvedValue(makeWorkerProgress({ missingFields: ['experience_types'] }));

    render(<ProfileCompletionSummary onClose={onClose} onGoToTab={vi.fn()} />);

    const list = await screen.findByTestId('incomplete-modal-pending-list');
    fireEvent.click(list.querySelector('button') as HTMLElement);

    expect(mockNavigate).toHaveBeenCalledWith('/worker/profile?tab=general&focus=experienceTypes');
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('server says null (unknown) → never the congratulations', async () => {
    mockGetProgress.mockResolvedValue(makeWorkerProgress({ missingFields: null as unknown as string[] }));

    render(<ProfileCompletionSummary onClose={vi.fn()} onGoToTab={vi.fn()} />);

    await waitFor(() => expect(screen.getByTestId('summary-pending')).toBeInTheDocument());
    expect(screen.getByTestId('summary-unknown')).toBeInTheDocument();
    expect(screen.queryByTestId('incomplete-modal-pending-list')).not.toBeInTheDocument();
    expect(screen.queryByTestId('summary-complete')).not.toBeInTheDocument();
  });
});
