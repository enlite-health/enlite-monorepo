/**
 * VacancyDetailPage.gate.test.tsx — D286 fase 2: containers e abas da vaga por célula.
 *  · card Paciente = `patient_identity` (célula do OUTRO titular; a rota já projetou o nome)
 *  · aba Encuadres = funnel/match/messaging · Talentum = prescreening/talentum · Links = vacancy
 *  · aba sem container legível SOME; a ativa cai na primeira visível
 * Mesmo harness do `.visual.test.tsx` (cards e abas dublados).
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { useAdminAuthStore } from '@presentation/stores/adminAuthStore';
import type { AuthzContract } from '@domain/entities/Authz';

// ── Mocks ────────────────────────────────────────────────────────────────────

const mockRefetch = vi.fn();
const mockNavigate = vi.fn();

vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual('react-router-dom');
  return {
    ...actual,
    useParams: () => ({ id: 'test-vacancy-id' }),
    useNavigate: () => mockNavigate,
  };
});

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock('@hooks/admin/useVacancyDetail', () => ({
  useVacancyDetail: vi.fn(),
}));

vi.mock('@presentation/components/ui/skeletons', () => ({
  DetailSkeleton: () => <div data-testid="detail-skeleton">Loading...</div>,
}));

vi.mock(
  '@presentation/components/features/admin/VacancyDetail/VacancyCaseCard',
  () => ({
    VacancyCaseCard: () => <div data-testid="vacancy-case-card">CaseCard</div>,
  }),
);

vi.mock(
  '@presentation/components/features/admin/VacancyDetail/VacancyPatientCard',
  () => ({
    VacancyPatientCard: () => (
      <div data-testid="vacancy-patient-card">PatientCard</div>
    ),
  }),
);

vi.mock(
  '@presentation/components/features/admin/VacancyDetail/VacancyProfessionCard',
  () => ({
    VacancyProfessionCard: () => (
      <div data-testid="vacancy-profession-card">ProfessionCard</div>
    ),
  }),
);

vi.mock(
  '@presentation/components/features/admin/VacancyDetail/Funnel/VacancyFunnelView',
  () => ({
    VacancyFunnelView: () => (
      <div data-testid="vacancy-encuadres-card">FunnelView</div>
    ),
  }),
);

vi.mock(
  '@presentation/components/features/admin/VacancyDetail/VacancySocialLinksCard',
  () => ({
    VacancySocialLinksCard: () => (
      <div data-testid="vacancy-social-links-card">SocialLinksCard</div>
    ),
  }),
);

vi.mock(
  '@presentation/components/features/admin/VacancyDetail/VacancyPrescreeningConfig',
  () => ({
    VacancyPrescreeningConfig: ({ isPublished }: { isPublished: boolean }) => (
      <div data-testid="vacancy-prescreening-config" data-published={String(isPublished)}>PrescreeningConfig</div>
    ),
  }),
);

vi.mock(
  '@presentation/components/features/admin/VacancyDetail/VacancyScheduleEditModal',
  () => ({
    VacancyScheduleEditModal: () => null,
  }),
);

import { useVacancyDetail } from '@hooks/admin/useVacancyDetail';
import VacancyDetailPage from '../VacancyDetailPage';

const mockVacancy = {
  id: 'test-vacancy-id',
  status: 'BUSQUEDA',
  country: 'AR',
  created_at: '2026-04-04T00:00:00Z',
  closed_at: null,
  providers_needed: 1,
  case_number: 748,
  vacancy_number: 1,
  patient_first_name: 'Juan',
  patient_last_name: 'Perez',
  patient_zone: 'Palermo',
  patient_city: null,
  patient_neighborhood: null,
  dependency_level: null,
  required_sex: 'M',
  required_professions: ['AT'],
  age_range_min: null,
  age_range_max: null,
  worker_attributes: null,
  service_type: null,
  city: null,
  schedule_days_hours: null,
  schedule: null,
  payment_term_days: null,
  net_hourly_rate: null,
  weekly_hours: null,
  encuadres: [],
  talentum_project_id: null,
  talentum_whatsapp_url: null,
  talentum_slug: null,
  talentum_published_at: null,
  talentum_description: null,
  social_short_links: null,
  publications: [],
  title: null,
};

function renderPage() {
  return render(
    <MemoryRouter>
      <VacancyDetailPage />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.mocked(useVacancyDetail).mockReturnValue({
    vacancy: mockVacancy as any,
    isLoading: false,
    error: null,
    refetch: mockRefetch,
  });
});


function comEnforcement(permissions: string[], enforcement: AuthzContract['enforcement']) {
  useAdminAuthStore.setState({
    authzStatus: 'ready',
    authz: { uid: 'u', tenantId: 't', status: 'ACTIVE', permissions, countries: [], groups: [], features: {}, enforcement } as AuthzContract,
  });
}
const aba = (nome: string) => screen.queryByRole('button', { name: new RegExp(`admin.vacancyDetail.tabs.${nome}`) });

describe('VacancyDetailPage — containers por célula (D286 fase 2)', () => {
  it('só vacancy:read: caso e perfil ficam; card Paciente SOME; só a aba Links existe e é a ativa', () => {
    comEnforcement(['vacancy:read'], 'on');
    renderPage();
    expect(screen.getByTestId('vacancy-case-card')).toBeInTheDocument();
    expect(screen.getByTestId('vacancy-profession-card')).toBeInTheDocument();
    expect(screen.queryByTestId('vacancy-patient-card')).not.toBeInTheDocument();
    expect(aba('encuadres')).not.toBeInTheDocument();
    expect(aba('talentum')).not.toBeInTheDocument();
    expect(aba('links')).toBeInTheDocument();
    expect(aba('links')?.className).toContain('bg-primary');
    expect(aba('notes')).toBeInTheDocument();
  });

  it('patient_identity:read devolve o card Paciente', () => {
    comEnforcement(['vacancy:read', 'patient_identity:read'], 'on');
    renderPage();
    expect(screen.getByTestId('vacancy-patient-card')).toBeInTheDocument();
  });

  it('funnel:read abre a aba Encuadres; prescreening:read sozinho abre Talentum com só a pré-seleção', async () => {
    comEnforcement(['vacancy:read', 'funnel:read', 'prescreening:read'], 'on');
    renderPage();
    expect(aba('encuadres')).toBeInTheDocument();
    expect(aba('talentum')).toBeInTheDocument();
    await userEvent.click(aba('talentum')!);
    expect(screen.getByTestId('vacancy-prescreening-config')).toBeInTheDocument();
  });

  it.each([['APPLICABLE', 'true'], ['NO_QUESTIONNAIRE', 'false']])('applicability=%s (sem talentum_project_id) → aviso "publicada" = %s', async (applicability, esperado) => {
    comEnforcement([], 'off');
    vi.mocked(useVacancyDetail).mockReturnValue({ vacancy: { ...mockVacancy, applicability } as any, isLoading: false, error: null, refetch: mockRefetch });
    renderPage();
    await userEvent.click(aba('talentum')!);
    expect(screen.getByTestId('vacancy-prescreening-config')).toHaveAttribute('data-published', esperado);
  });

  it('enforcement=off: tudo como antes (3 abas, card Paciente)', () => {
    comEnforcement([], 'off');
    renderPage();
    expect(screen.getByTestId('vacancy-patient-card')).toBeInTheDocument();
    expect(aba('encuadres')).toBeInTheDocument();
    expect(aba('talentum')).toBeInTheDocument();
    expect(aba('links')).toBeInTheDocument();
  });
});

describe('VacancyDetailPage — atalho para o itinerário do paciente (spec 041 R4)', () => {
  const comPaciente = (patient_id: string | null, contracted_service_id: string | null = null) =>
    vi.mocked(useVacancyDetail).mockReturnValue({
      vacancy: { ...mockVacancy, patient_id, contracted_service_id } as any,
      isLoading: false,
      error: null,
      refetch: mockRefetch,
    });

  it('com patient_id e SERVIÇO de origem: leva a /admin/patients/:id?tab=itinerary&serviceId=:sid (a aba abre direto no serviço, spec 069)', async () => {
    comEnforcement([], 'off');
    comPaciente('pat-42', 'svc-7');
    mockNavigate.mockClear();
    renderPage();
    await userEvent.click(screen.getByTestId('vacancy-view-patient-itinerary'));
    expect(mockNavigate).toHaveBeenCalledWith('/admin/patients/pat-42?tab=itinerary&serviceId=svc-7');
  });

  it('com patient_id mas vaga criada direto (sem serviço): segue para a aba SEM serviceId (cai na lista)', async () => {
    comEnforcement([], 'off');
    comPaciente('pat-42', null);
    mockNavigate.mockClear();
    renderPage();
    await userEvent.click(screen.getByTestId('vacancy-view-patient-itinerary'));
    expect(mockNavigate).toHaveBeenCalledWith('/admin/patients/pat-42?tab=itinerary');
  });

  it('sem patient_id: o botão não aparece', () => {
    comEnforcement([], 'off');
    comPaciente(null);
    renderPage();
    expect(screen.queryByTestId('vacancy-view-patient-itinerary')).not.toBeInTheDocument();
  });
});

describe('VacancyDetailPage — título da vaga só com o código sem patient_identity (093)', () => {
  const CASO = 'admin.vacancyDetail.case 748-1';
  const comVaga = (patch: Record<string, unknown>) =>
    vi.mocked(useVacancyDetail).mockReturnValue({
      vacancy: { ...mockVacancy, ...patch } as any,
      isLoading: false,
      error: null,
      refetch: mockRefetch,
    });
  const h1 = () => screen.getByRole('heading', { level: 1 });

  it('(a) sem a célula, API projetou o nome redigido: título é só o código, sem "—" nem "Contato restrito"', () => {
    comVaga({ patient_first_name: 'Contato restrito', patient_last_name: null });
    comEnforcement(['vacancy:read'], 'on');
    renderPage();
    expect(h1().textContent).toBe(CASO);
    expect(h1().textContent).not.toContain('—');
    expect(h1().textContent).not.toContain('Contato restrito');
  });

  it('(b) sem a célula, mesmo se a API NÃO projetou (nome real no payload): o front decide pela célula, não pela sentinela', () => {
    comVaga({ patient_first_name: 'Paciente', patient_last_name: 'Ficticio' });
    comEnforcement(['vacancy:read'], 'on');
    renderPage();
    expect(h1().textContent).toBe(CASO);
    expect(h1().textContent).not.toContain('Ficticio');
  });

  it('(c) com patient_identity:read: título traz o nome', () => {
    comVaga({ patient_first_name: 'Paciente', patient_last_name: 'Ficticio' });
    comEnforcement(['vacancy:read', 'patient_identity:read'], 'on');
    renderPage();
    expect(h1().textContent).toContain(' — Paciente Ficticio');
  });

  it('(d) enforcement=off, sem células: título traz o nome (freio de rollout D268)', () => {
    comVaga({ patient_first_name: 'Paciente', patient_last_name: 'Ficticio' });
    comEnforcement([], 'off');
    renderPage();
    expect(h1().textContent).toContain(' — Paciente Ficticio');
  });
});
