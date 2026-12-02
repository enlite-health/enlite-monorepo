/**
 * AdminWorkersPage.debounce.test.tsx — durante o debounce do "Buscar" o input já mostra o
 * valor novo mas o hook ainda devolve a resposta do filtro anterior. A página tem de tratar
 * essa janela como "carregando" (skeleton), senão a tabela exibe linhas de outro filtro.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (k: string, f?: string) => (typeof f === 'string' ? f : k), i18n: { language: 'es' } }) }));
vi.mock('react-router-dom', () => ({ useNavigate: () => vi.fn() }));
vi.mock('@presentation/hooks/useAdminAuth', () => ({ useAdminAuth: () => ({ adminProfile: {}, isAuthenticated: true, isLoading: false }) }));
vi.mock('@hooks/admin/useCaseOptions', () => ({ useCaseOptions: () => ({ options: [], isLoading: false }) }));
const useWorkersData = vi.fn();
vi.mock('@hooks/admin/useWorkersData', () => ({ useWorkersData: (...a: unknown[]) => useWorkersData(...a) }));
vi.mock('@infrastructure/http/AdminApiService', () => ({
  AdminApiService: new Proxy({}, { get: () => vi.fn().mockResolvedValue([]) }),
}));
vi.mock('@presentation/components/features/admin/WorkerFilters', () => ({
  WorkerFilters: (p: any) => (
    <input data-testid="f-busca" value={p.searchValue} onChange={(e) => p.onSearchChange(e.target.value)} />
  ),
}));
vi.mock('@presentation/components/features/admin/WorkerStatsCards', () => ({ WorkerStatsCards: () => null }));
vi.mock('@presentation/components/features/admin/WorkerExport/WorkerExportModal', () => ({ WorkerExportModal: () => null }));
vi.mock('@presentation/components/features/admin/WorkersTable', () => ({
  WorkersTable: () => <div data-testid="tabela" />,
}));
vi.mock('@presentation/components/ui/skeletons', () => ({ TableSkeleton: () => <div data-testid="skeleton" /> }));

import { AdminWorkersPage } from '../AdminWorkersPage';

const ultimosFiltros = () => useWorkersData.mock.calls[useWorkersData.mock.calls.length - 1][0];

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ shouldAdvanceTime: true });
  useWorkersData.mockReturnValue({
    workers: [{ id: 'w1', name: 'Resposta Velha', email: 'a@x', casesCount: 0, documentsComplete: false, documentsStatus: 'pending', platform: '', createdAt: '2026-08-29T00:00:00Z' }],
    total: 1, stats: null, isLoading: false, error: null, refetch: vi.fn(),
  });
});
afterEach(() => { vi.useRealTimers(); });

describe('AdminWorkersPage — janela do debounce do Buscar', () => {
  it('enquanto o input difere do filtro aplicado: skeleton, sem tabela; depois do debounce a tabela volta', async () => {
    render(<AdminWorkersPage />);
    expect(screen.getByTestId('tabela')).toBeInTheDocument();

    await userEvent.setup({ advanceTimers: vi.advanceTimersByTime }).type(screen.getByTestId('f-busca'), 'ana');
    act(() => { vi.advanceTimersByTime(100); });

    expect(ultimosFiltros().search).toBeUndefined();
    expect(screen.queryByTestId('tabela')).toBeNull();
    expect(screen.getByTestId('skeleton')).toBeInTheDocument();

    act(() => { vi.advanceTimersByTime(400); });
    expect(ultimosFiltros().search).toBe('ana');
    expect(screen.getByTestId('tabela')).toBeInTheDocument();
  });
});
