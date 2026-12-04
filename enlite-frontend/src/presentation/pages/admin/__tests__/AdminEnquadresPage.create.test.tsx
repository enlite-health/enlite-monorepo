/**
 * AdminEnquadresPage — "Crear evento" na lista global (spec 113, fatia 2): o botão segue `enquadre_event:create` (A6, sem
 * permissão nova), a vacante é achada pelo código do caso (`?case=`, sem filtro de status) e o evento criado aparece na lista
 * sem recarregar a página (R5). Dados sintéticos; HTTP mockado só na fronteira do cliente. Idioma: es.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import i18n from '@infrastructure/i18n/config';
import { useAdminAuthStore } from '@presentation/stores/adminAuthStore';
import type { EnquadreGlobalList } from '@domain/entities/EnquadreEvent';

const api = vi.hoisted(() => ({
  listAll: vi.fn(), listHosts: vi.fn(), listAvailableWorkers: vi.fn(), listHostFreeSlots: vi.fn(), createEvent: vi.fn(),
}));
const vacancies = vi.hoisted(() => ({ listVacancies: vi.fn() }));
vi.mock('@infrastructure/http/AdminEnquadreApiService', () => ({ AdminEnquadreApiService: api }));
vi.mock('@infrastructure/http/AdminVacancyListApiService', () => ({ AdminVacancyListApiService: vacancies }));

import AdminEnquadresPage from '../AdminEnquadresPage';

const VAC = '00000000-0000-4000-8000-000000000616';
const HOST = 'h-1';
const empty: EnquadreGlobalList = {
  items: [], total: 0, convokedTotal: 0, hosts: [],
  range: { from: '2026-12-07', to: '2026-12-13', defaulted: true }, scope: { countries: ['AR'], requested: 'ALL' },
};
const setAuth = (permissions: string[]) =>
  useAdminAuthStore.setState({ authzStatus: 'ready', authz: { uid: 'u', tenantId: 't', status: 'ACTIVE', permissions, countries: ['AR'], groups: [], features: {}, enforcement: 'on' } });
const mount = () => render(<MemoryRouter initialEntries={['/admin/enquadres']}><AdminEnquadresPage /></MemoryRouter>);

beforeAll(async () => { await i18n.changeLanguage('es'); });
beforeEach(() => {
  Object.values(api).forEach((f) => f.mockReset());
  vacancies.listVacancies.mockReset();
  api.listAll.mockResolvedValue(empty);
  api.listHosts.mockResolvedValue([{ id: HOST, name: 'Entrevistadora Ficticia', linkState: 'linked' }]);
  api.listAvailableWorkers.mockResolvedValue({ workers: [], count: 0 });
  api.listHostFreeSlots.mockResolvedValue([]);
  api.createEvent.mockResolvedValue({});
  vacancies.listVacancies.mockResolvedValue({ data: [{ id: VAC, caseNumber: 616, caseOrdinal: 1 }], total: 1 });
});
afterEach(() => { cleanup(); useAdminAuthStore.setState({ authz: null, authzStatus: 'idle' }); });

describe('AdminEnquadresPage — Crear evento (spec 113)', () => {
  it('A6: sem enquadre_event:create o botão não aparece; com ela aparece', async () => {
    setAuth(['enquadre_event:read', 'vacancy:read']);
    mount();
    await screen.findByTestId('enquadres-page');
    expect(screen.queryByTestId('enquadres-create-button')).not.toBeInTheDocument();
    cleanup();
    setAuth(['enquadre_event:read', 'vacancy:read', 'enquadre_event:create']);
    mount();
    expect(await screen.findByTestId('enquadres-create-button')).toHaveTextContent('Crear evento');
  });

  it('busca 616#01 por `case` (com as de baja), escolhe, cria SEM prestador e a lista recarrega', async () => {
    setAuth(['enquadre_event:read', 'vacancy:read', 'enquadre_event:create']);
    const user = userEvent.setup();
    mount();
    await user.click(await screen.findByTestId('enquadres-create-button'));
    await user.click(screen.getByTestId('enquadres-create-vacancy'));
    await user.type(screen.getByTestId('enquadres-create-vacancy-search'), '616#01');
    await waitFor(() => expect(vacancies.listVacancies).toHaveBeenLastCalledWith({ case: '616#01', include_baja: 'true', limit: '20' }));
    await user.click(within(await screen.findByRole('option', { name: '616#01' })).getByRole('button'));

    expect(await screen.findByTestId('enquadres-create-vacancy-label-chosen')).toHaveTextContent('616#01');
    expect(await screen.findByTestId('enquadre-create-workers-empty')).toHaveTextContent('Podés crear el evento igual y convocar después.');
    await user.click(await screen.findByTestId(`enquadre-create-host-${HOST}`));
    fireEvent.change(screen.getByTestId('enquadre-create-date-input'), { target: { value: '2099-12-10' } });
    fireEvent.change(screen.getByTestId('enquadre-create-time-input'), { target: { value: '14:00' } });
    const listCalls = api.listAll.mock.calls.length;
    await user.click(screen.getByTestId('enquadre-create-submit'));

    await waitFor(() => expect(api.createEvent).toHaveBeenCalledWith(VAC, { hostId: HOST, startsAt: '2099-12-10T14:00', durationMinutes: 60, workerIds: [] }));
    await waitFor(() => expect(screen.queryByTestId('enquadre-create-drawer')).not.toBeInTheDocument());
    await waitFor(() => expect(api.listAll.mock.calls.length).toBeGreaterThan(listCalls)); // R5: recarrega sem F5
  });

  it('texto sem número não pergunta ao servidor; "Cambiar" volta à escolha da vacante', async () => {
    setAuth(['enquadre_event:read', 'vacancy:read', 'enquadre_event:create']);
    const user = userEvent.setup();
    mount();
    await user.click(await screen.findByTestId('enquadres-create-button'));
    await user.click(screen.getByTestId('enquadres-create-vacancy'));
    await user.type(screen.getByTestId('enquadres-create-vacancy-search'), 'abc');
    await new Promise((r) => { setTimeout(r, 400); });
    expect(vacancies.listVacancies).not.toHaveBeenCalled();

    await user.clear(screen.getByTestId('enquadres-create-vacancy-search'));
    await user.type(screen.getByTestId('enquadres-create-vacancy-search'), '616');
    await user.click(within(await screen.findByRole('option', { name: '616#01' })).getByRole('button'));
    await user.click(await screen.findByTestId('enquadres-create-vacancy-change'));
    expect(await screen.findByTestId('enquadres-create-drawer')).toBeInTheDocument();
    expect(screen.queryByTestId('enquadre-create-drawer')).not.toBeInTheDocument();
  });
});
