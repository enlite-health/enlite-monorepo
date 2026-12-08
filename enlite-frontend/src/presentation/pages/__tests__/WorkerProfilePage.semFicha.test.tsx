import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { claimServiceMock } from './claimConsent.helpers';

/**
 * Sem ficha, sem wizard: init que não dá `ok` (e-mail não verificado, claim pendente, erro) não pode deixar
 * as abas do perfil aparecerem — cada blur delas é um salvamento que o backend barra (403), 103 numa pessoa em prd.
 */
const initWorker = vi.fn();
const getProgress = vi.fn();
vi.mock('react-router-dom', () => ({ useSearchParams: () => [new URLSearchParams()] }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (k: string, d?: unknown) => (typeof d === 'string' ? d : k), i18n: { language: 'es' } }) }));
vi.mock('@presentation/hooks/useAuth', () => ({
  useAuth: () => ({ user: { id: 'uid-1', email: 'g@x.com', name: 'G', roles: [] }, logout: vi.fn() }),
}));
vi.mock('@presentation/hooks/useWorkerApi', () => ({
  useWorkerApi: () => ({ getProgress: (...a: unknown[]) => getProgress(...a), initWorker: (...a: unknown[]) => initWorker(...a) }),
}));
vi.mock('@presentation/config/workerNavigation', () => ({ useWorkerNavItems: () => [] }));
vi.mock('@presentation/components/templates/DashboardLayout', () => ({
  AppLayout: ({ children }: { children: React.ReactNode }) => <main>{children}</main>,
}));
vi.mock('../tabs/GeneralInfoTab', () => ({ GeneralInfoTab: () => <div data-testid="wizard-tab" /> }));
vi.mock('../tabs/ServiceAddressTab', () => ({ ServiceAddressTab: () => <div /> }));
vi.mock('../tabs/AvailabilityTab', () => ({ AvailabilityTab: () => <div /> }));
vi.mock('../tabs/DocumentsTab', () => ({ DocumentsTab: () => <div /> }));
vi.mock('@presentation/components/molecules/ProfileWizardFooter', () => ({ ProfileWizardFooter: () => <div /> }));
vi.mock('@presentation/components/organisms/ProfileCompletionSummary', () => ({ ProfileCompletionSummary: () => <div /> }));
vi.mock('@infrastructure/http/AuthClaimApiService', () => claimServiceMock());
vi.mock('@infrastructure/services/FirebaseAuthService', () => ({ FirebaseAuthService: class {} }));

import { WorkerProfilePage } from '../WorkerProfilePage';

describe('WorkerProfilePage — sem ficha o wizard não renderiza', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getProgress.mockRejectedValue(new Error('404'));
  });

  it('controle: com ficha (progress ok) o wizard aparece', async () => {
    getProgress.mockReset();
    getProgress.mockResolvedValue({ id: 'w-1', email: 'g@x.com' });
    render(<WorkerProfilePage />);
    expect(await screen.findByTestId('wizard-tab')).toBeTruthy();
    expect(initWorker).not.toHaveBeenCalled();
  });

  it('init EMAIL_NOT_VERIFIED → tela "Revisá tu correo" e nenhuma aba do wizard', async () => {
    initWorker.mockRejectedValue(new Error('EMAIL_NOT_VERIFIED'));
    render(<WorkerProfilePage />);
    expect(await screen.findByTestId('email-not-verified')).toBeTruthy();
    expect(screen.queryByTestId('wizard-tab')).toBeNull();
    expect(screen.queryByTestId('tab-desktop-nav')).toBeNull();
  });

  it('init claim_pending → modal do código e nenhuma aba do wizard', async () => {
    initWorker.mockResolvedValue({ status: 'claim_pending', candidateWorkerId: 'c-1', phoneMasked: '•••1243', verificationSid: 'VE1' });
    render(<WorkerProfilePage />);
    expect(await screen.findByRole('dialog')).toBeTruthy();
    expect(screen.queryByTestId('wizard-tab')).toBeNull();
    expect(screen.queryByTestId('tab-desktop-nav')).toBeNull();
  });

  it('init com erro qualquer (ex.: 500) → aviso de erro e nenhuma aba do wizard', async () => {
    initWorker.mockRejectedValue(new Error('boom'));
    render(<WorkerProfilePage />);
    await waitFor(() => expect(screen.getByText('boom')).toBeTruthy());
    expect(screen.queryByTestId('wizard-tab')).toBeNull();
    expect(screen.queryByTestId('tab-desktop-nav')).toBeNull();
  });
});
