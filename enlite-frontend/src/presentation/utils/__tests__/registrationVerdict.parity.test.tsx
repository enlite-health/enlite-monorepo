/**
 * spec 130 / P1 — one verdict for "registration complete".
 * The profile summary modal and the home must agree for the same server answer:
 * `summary-complete` is shown if and only if `complete-profile-notice` is NOT shown.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, cleanup } from '@testing-library/react';
import { makeWorkerProgress } from '../../../test/workerProgressFixtures';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (k: string) => k }) }));
vi.mock('react-router-dom', () => ({ useNavigate: () => vi.fn(), useLocation: () => ({ pathname: '/', state: null }) }));
vi.mock('@presentation/hooks/useAuth', () => ({ useAuth: () => ({ user: { id: 'w1', name: 'Ana' } }) }));
vi.mock('@infrastructure/analytics/clarity', () => ({ identifyClarity: vi.fn() }));
vi.mock('@presentation/config/workerNavigation', () => ({ useWorkerNavItems: () => [] }));
vi.mock('@presentation/stores/workerRegistrationStore', () => ({ useWorkerRegistrationStore: () => null }));
vi.mock('@presentation/components/templates/DashboardLayout', () => ({
  AppLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock('@presentation/components/templates/DashboardLayout/TopNavbar', () => ({ TopNavbar: () => <div /> }));
vi.mock('@presentation/components/organisms/PendingTasksCard', () => ({ PendingTasksCard: () => null }));
vi.mock('@presentation/components/features/worker/JobsEmbeddedSection', () => ({
  JobsEmbeddedSection: () => <div />,
}));
vi.mock('@presentation/components/features/worker/JobsRadiusMap', async (orig) => ({
  ...(await orig<object>()),
  JobsRadiusMap: () => <div />,
}));

const mockGetProgress = vi.fn();
const mockGetAvailability = vi.fn();
vi.mock('@presentation/hooks/useWorkerApi', () => ({
  useWorkerApi: () => ({ getProgress: mockGetProgress, getAvailability: mockGetAvailability }),
}));

const mockGetDocuments = vi.fn();
vi.mock('@infrastructure/http/DocumentApiService', () => ({
  DocumentApiService: { getDocuments: (...a: unknown[]) => mockGetDocuments(...a) },
}));

const mockGetHome = vi.fn();
vi.mock('@infrastructure/http/WorkerJobsByRadiusApiService', () => {
  class WorkerJobsByRadiusError extends Error {
    code = '';
  }
  return { WorkerJobsByRadiusApiService: { getHome: (...a: unknown[]) => mockGetHome(...a) }, WorkerJobsByRadiusError };
});

import { WorkerHome } from '../../pages/home/WorkerHome';
import { ProfileCompletionSummary } from '../../components/organisms/ProfileCompletionSummary';

const ALL_DOCS = { identityDocumentUrl: 'p/id.pdf', criminalRecordUrl: 'p/cr.pdf' };
const radiusOk = { items: [], center: { lat: -34.6, lng: -58.38 }, applied: { schedule: true, profession: true, sex: true }, missing: [] };

interface Fixture {
  name: string;
  missingFields: string[] | null;
  docs: object;
  radius: object;
}

const FIXTURES: Fixture[] = [
  { name: 'server says []', missingFields: [], docs: ALL_DOCS, radius: radiusOk },
  { name: "server says ['experience_types']", missingFields: ['experience_types'], docs: ALL_DOCS, radius: radiusOk },
  { name: "server says ['doc_resume_cv']", missingFields: ['doc_resume_cv'], docs: ALL_DOCS, radius: radiusOk },
  { name: "server says ['worker_service_areas']", missingFields: ['worker_service_areas'], docs: ALL_DOCS, radius: radiusOk },
  { name: 'server says null (unknown)', missingFields: null, docs: ALL_DOCS, radius: radiusOk },
  { name: 'server says [], local documents incomplete', missingFields: [], docs: { identityDocumentUrl: 'p/id.pdf' }, radius: radiusOk },
  { name: "server says [], radius answers missing ['address']", missingFields: [], docs: ALL_DOCS, radius: { ...radiusOk, center: null, missing: ['address'] } },
];

describe('registration verdict parity — modal x home', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    cleanup();
  });

  it.each(FIXTURES)('$name → summary-complete iff no complete-profile-notice', async (f) => {
    mockGetProgress.mockResolvedValue(makeWorkerProgress({ missingFields: f.missingFields as string[] }));
    mockGetAvailability.mockResolvedValue([]);
    mockGetDocuments.mockResolvedValue(f.docs);
    mockGetHome.mockResolvedValue(f.radius);

    const modal = render(<ProfileCompletionSummary onClose={vi.fn()} onGoToTab={vi.fn()} />);
    await waitFor(() => expect(modal.queryByTestId('summary-complete') ?? modal.queryByTestId('summary-pending')).not.toBeNull());
    const modalComplete = modal.queryByTestId('summary-complete') !== null;
    modal.unmount();

    render(<WorkerHome />);
    await waitFor(() => expect(screen.queryByTestId('radius-loading')).not.toBeInTheDocument());
    await new Promise((r) => setTimeout(r, 50));
    const homeLocked = screen.queryByTestId('complete-profile-notice') !== null;

    expect(modalComplete).toBe(!homeLocked);
  });
});
