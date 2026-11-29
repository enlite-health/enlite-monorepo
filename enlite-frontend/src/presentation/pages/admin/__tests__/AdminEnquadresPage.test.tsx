/**
 * AdminEnquadresPage (spec 076): totais do SERVIDOR (não da página), vazio, erro + retry, trava das duas células, href da
 * linha, selo de importação bloqueada e FUSO do país do evento (mapa trocado: AR e BR têm o mesmo -03 hoje, e um teste com
 * os fusos reais passaria por coincidência). Idioma: es.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import i18n from '@infrastructure/i18n/config';
import { useAdminAuthStore } from '@presentation/stores/adminAuthStore';
import type { EnquadreGlobalList, EnquadreGlobalListItem } from '@domain/entities/EnquadreEvent';
import { ApiError } from '@infrastructure/http/ApiError';

vi.mock('@presentation/utils/countryTimeZone', () => ({
  COUNTRY_TIME_ZONE: { AR: 'Etc/GMT+3', BR: 'Etc/GMT-5', UY: 'Etc/GMT+3' },
}));
const api = vi.hoisted(() => ({ listAll: vi.fn() }));
vi.mock('@infrastructure/http/AdminEnquadreApiService', () => ({ AdminEnquadreApiService: api }));

import AdminEnquadresPage from '../AdminEnquadresPage';

const item = (over: Partial<EnquadreGlobalListItem> & { id: string }): EnquadreGlobalListItem => ({
  jobPostingId: `jp-${over.id}`, caseNumber: 1234, caseOrdinal: 2, eventCode: `ENC-${over.id.toUpperCase()}`,
  startsAt: '2026-10-28T17:00:00.000Z', endsAt: '2026-10-28T18:00:00.000Z', country: 'AR', hostName: 'Entrevistadora Ficticia',
  status: 'open', phase: 'scheduled', convokedCount: 3, selectedCount: 1, quickResponseCount: 1, rejectedCount: 1, importBlocked: null, ...over,
});
const list = (items: EnquadreGlobalListItem[], over: Partial<EnquadreGlobalList> = {}): EnquadreGlobalList => ({
  items, total: items.length, convokedTotal: items.length * 3, hosts: ['Entrevistadora Ficticia'],
  range: { from: '2026-10-26', to: '2026-11-01', defaulted: true }, scope: { countries: ['AR'], requested: 'ALL' }, ...over,
});

const Where = () => <span data-testid="where">{useLocation().pathname + useLocation().search}</span>;
const mount = (url = '/admin/enquadres') =>
  render(
    <MemoryRouter initialEntries={[url]}>
      <Where />
      <Routes>
        <Route path="/admin/enquadres" element={<AdminEnquadresPage />} />
        <Route path="/admin" element={<span data-testid="admin-home" />} />
        <Route path="/admin/vacancies/:id" element={<span data-testid="vacancy-detail" />} />
      </Routes>
    </MemoryRouter>,
  );
const setAuth = (permissions: string[], enforcement: 'on' | 'off') =>
  useAdminAuthStore.setState({ authzStatus: 'ready', authz: { uid: 'u', tenantId: 't', status: 'ACTIVE', permissions, countries: ['AR'], groups: [], features: {}, enforcement } });

beforeAll(async () => { await i18n.changeLanguage('es'); });
beforeEach(() => { api.listAll.mockReset(); setAuth([], 'off'); });
afterEach(() => { cleanup(); useAdminAuthStore.setState({ authz: null, authzStatus: 'idle' }); });

describe('AdminEnquadresPage', () => {
  it('🔴 os totais vêm do servidor, não da página: 20 linhas e total=25 mostram 25', async () => {
    const rows = Array.from({ length: 20 }, (_, i) => item({ id: `e${i}` }));
    api.listAll.mockResolvedValue(list(rows, { total: 25, convokedTotal: 71 }));
    mount();
    expect((await screen.findByTestId('enquadres-totals')).textContent).toBe('25 encuadres · 71 convocados');
    expect(screen.getAllByTestId('enquadres-row')).toHaveLength(20);
  });

  it('singular: 1 encuadre · 1 convocado', async () => {
    api.listAll.mockResolvedValue(list([item({ id: 'a' })], { total: 1, convokedTotal: 1 }));
    mount();
    expect((await screen.findByTestId('enquadres-totals')).textContent).toBe('1 encuadre · 1 convocado');
  });

  it('vazio mostra o intervalo e os campos Desde/Hasta vêm preenchidos pela semana do servidor, sem tocar a URL', async () => {
    api.listAll.mockResolvedValue(list([], { total: 0, convokedTotal: 0 }));
    mount();
    expect((await screen.findByTestId('enquadres-empty')).textContent).toBe('No hay encuadres entre 26/10/2026 y 01/11/2026.');
    expect(screen.getByTestId('enquadres-filter-from')).toHaveValue('2026-10-26');
    expect(screen.getByTestId('enquadres-filter-to')).toHaveValue('2026-11-01');
    expect(screen.getByTestId('where').textContent).toBe('/admin/enquadres');
    const sent = api.listAll.mock.calls[0][0];
    expect(sent.from).toBeUndefined();
    expect(sent.to).toBeUndefined();
    expect(sent).toMatchObject({ limit: 20, offset: 0 });
  });

  it('erro mostra o texto do code e "Intentar de nuevo" recarrega', async () => {
    api.listAll.mockRejectedValueOnce(new ApiError({ success: false, error: 'x', code: 'COUNTRY_SCOPE_REQUIRED' }, 403));
    api.listAll.mockResolvedValueOnce(list([item({ id: 'a' })]));
    mount();
    expect((await screen.findByTestId('enquadres-error')).textContent).toContain('No tenés acceso a los países de esta lista.');
    await userEvent.click(screen.getByTestId('enquadres-retry'));
    expect(await screen.findByTestId('enquadres-row')).toBeInTheDocument();
    expect(api.listAll).toHaveBeenCalledTimes(2);
  });

  it('🔴 com enforcement on e SÓ uma das células, navega a /admin e não chama a API', async () => {
    setAuth(['enquadre_event:read'], 'on');
    mount();
    await waitFor(() => expect(screen.getByTestId('admin-home')).toBeInTheDocument());
    expect(api.listAll).not.toHaveBeenCalled();
  });

  it('com as duas células abre e lista', async () => {
    setAuth(['enquadre_event:read', 'vacancy:read'], 'on');
    api.listAll.mockResolvedValue(list([item({ id: 'a' })]));
    mount();
    expect(await screen.findByTestId('enquadres-page')).toBeInTheDocument();
  });

  it('a linha leva à aba Enquadre da vaga com o evento (clique) e o link tem o href certo', async () => {
    api.listAll.mockResolvedValue(list([item({ id: 'ev1' })]));
    mount();
    const row = await screen.findByTestId('enquadres-row');
    expect(row).toHaveAttribute('data-event-id', 'ev1');
    expect(within(row).getByTestId('enquadres-row-link')).toHaveAttribute('href', '/admin/vacancies/jp-ev1?tab=enquadre&event=ev1');
    await userEvent.click(row);
    expect(screen.getByTestId('vacancy-detail')).toBeInTheDocument();
    expect(screen.getByTestId('where').textContent).toBe('/admin/vacancies/jp-ev1?tab=enquadre&event=ev1');
  });

  it('colunas de desfecho (094): 3 células por linha com o número do servidor e cabeçalhos em es e pt-BR', async () => {
    api.listAll.mockResolvedValue(list([item({ id: 'ev1', convokedCount: 7, selectedCount: 2, quickResponseCount: 3, rejectedCount: 1 })]));
    mount();
    const row = await screen.findByTestId('enquadres-row');
    expect(within(row).getByTestId('enquadres-row-convoked').textContent).toBe('7');
    expect(within(row).getByTestId('enquadres-row-selected').textContent).toBe('2');
    expect(within(row).getByTestId('enquadres-row-quick-response').textContent).toBe('3');
    expect(within(row).getByTestId('enquadres-row-rejected').textContent).toBe('1');
    const headers = (): string[] => screen.getAllByRole('columnheader').map((h) => h.textContent ?? '');
    expect(headers()).toEqual(['Fecha y hora', 'Entrevistador', 'Caso', 'Convocados', 'Seleccionados', 'Equipo de Respuesta Rápida', 'Rechazados', 'Estado', 'Importación']);
    await i18n.changeLanguage('pt-BR');
    try {
      await waitFor(() => expect(headers()).toEqual(['Data e hora', 'Entrevistador', 'Caso', 'Convocados', 'Selecionados', 'Equipe de Resposta Rápida', 'Rejeitados', 'Estado', 'Importação']));
    } finally {
      await i18n.changeLanguage('es');
    }
  });

  it('Enter na linha também abre', async () => {
    api.listAll.mockResolvedValue(list([item({ id: 'ev1' })]));
    mount();
    const row = await screen.findByTestId('enquadres-row');
    row.focus();
    await userEvent.keyboard('{Enter}');
    expect(screen.getByTestId('where').textContent).toContain('event=ev1');
  });

  it('evento com importação bloqueada mostra o chip "Bloqueada" e o motivo traduzido no title e no aria-label; motivo desconhecido cai no código cru', async () => {
    api.listAll.mockResolvedValue(list([
      item({ id: 'a', importBlocked: { reason: 'meet_scope_missing' } }),
      item({ id: 'b', importBlocked: { reason: 'motivo_novo' } }),
      item({ id: 'c' }),
    ]));
    mount();
    const blocked = await screen.findAllByTestId('enquadres-import-blocked');
    expect(blocked).toHaveLength(2);
    expect(blocked[0].textContent).toBe('Bloqueada');
    expect(blocked[0]).toHaveAttribute('title', 'Importación bloqueada: Falta el permiso de Google Meet');
    expect(blocked[0]).toHaveAttribute('aria-label', 'Importación bloqueada: Falta el permiso de Google Meet');
    expect(blocked[1]).toHaveAttribute('title', 'Importación bloqueada: motivo_novo');
    expect(blocked[1]).toHaveAttribute('data-reason', 'motivo_novo');
  });

  it('🔴 fuso: o mesmo instante sai 14:00 no evento AR e 22:00 no evento BR (mapa trocado)', async () => {
    api.listAll.mockResolvedValue(list([item({ id: 'ar', country: 'AR' }), item({ id: 'br', country: 'BR' })]));
    mount();
    const rows = await screen.findAllByTestId('enquadres-row');
    expect(within(rows[0]).getByTestId('enquadres-row-link').textContent).toBe('28/10 14:00');
    expect(within(rows[1]).getByTestId('enquadres-row-link').textContent).toBe('28/10 22:00');
  });

  it('seletor de país só com escopo > 1; página 2 vai para a URL e o offset segue', async () => {
    api.listAll.mockResolvedValue(list([item({ id: 'a' })], { total: 45, scope: { countries: ['AR', 'BR'], requested: 'ALL' } }));
    mount();
    await screen.findByTestId('enquadres-row');
    expect(screen.getByTestId('enquadres-filter-country')).toBeInTheDocument();
    await userEvent.click(screen.getByLabelText(i18n.t('common.nextPage')));
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/admin/enquadres?page=2'));
    await waitFor(() => expect(api.listAll).toHaveBeenLastCalledWith(expect.objectContaining({ offset: 20, limit: 20 })));
  });

  it('país único no escopo: sem seletor de país', async () => {
    api.listAll.mockResolvedValue(list([item({ id: 'a' })]));
    mount();
    await screen.findByTestId('enquadres-row');
    expect(screen.queryByTestId('enquadres-filter-country')).toBeNull();
  });

  it('🔴 Hasta anterior a Desde: Desde se ajusta para Hasta - 6, a API é chamada e NÃO há alerta de erro', async () => {
    api.listAll.mockResolvedValue(list([item({ id: 'a' })]));
    mount();
    await screen.findByTestId('enquadres-row');
    const to = screen.getByTestId('enquadres-filter-to');
    await userEvent.clear(to);
    await userEvent.type(to, '2026-10-01');
    fireEvent.blur(to);
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/admin/enquadres?from=2026-09-25&to=2026-10-01'));
    await waitFor(() => expect(api.listAll).toHaveBeenLastCalledWith(expect.objectContaining({ from: '2026-09-25', to: '2026-10-01' })));
    expect(screen.queryByTestId('enquadres-range-error')).toBeNull();
    expect((screen.getByTestId('enquadres-filter-from') as HTMLInputElement).value).toBe('2026-09-25');
  });

  it('🔴 mudar Desde para a semana passada SEM clicar em Aplicar chama a API ao sair do campo com o novo período', async () => {
    api.listAll.mockResolvedValue(list([item({ id: 'a' })]));
    mount();
    await screen.findByTestId('enquadres-row');
    const from = screen.getByTestId('enquadres-filter-from');
    await userEvent.clear(from);
    await userEvent.type(from, '2026-10-19');
    expect(api.listAll).toHaveBeenCalledTimes(1); // digitar não aplica
    fireEvent.blur(from);
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/admin/enquadres?from=2026-10-19&to=2026-11-01'));
    await waitFor(() => expect(api.listAll).toHaveBeenLastCalledWith(expect.objectContaining({ from: '2026-10-19', to: '2026-11-01' })));
  });

  it('🔴 digitação segmento a segmento (valores intermediários) não reescreve a outra ponta: só o valor final aplica', async () => {
    api.listAll.mockResolvedValue(list([item({ id: 'a' })]));
    mount();
    await screen.findByTestId('enquadres-row');
    const from = screen.getByTestId('enquadres-filter-from');
    const to = screen.getByTestId('enquadres-filter-to');
    fireEvent.change(from, { target: { value: '2026-11-30' } });
    fireEvent.blur(from, { relatedTarget: to }); // Desde -> Hasta: não aplica no meio
    fireEvent.change(to, { target: { value: '2026-01-06' } }); // mês ainda "01": intermediário
    fireEvent.change(to, { target: { value: '2026-12-06' } });
    expect(api.listAll).toHaveBeenCalledTimes(1); // nada aplicado no meio da digitação
    fireEvent.blur(to);
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/admin/enquadres?from=2026-11-30&to=2026-12-06'));
    expect(api.listAll).not.toHaveBeenCalledWith(expect.objectContaining({ from: '2026-09-06' }));
  });

  it('🔴 Desde depois de Hasta: Enter aplica com Hasta = Desde + 6, sem alerta', async () => {
    api.listAll.mockResolvedValue(list([item({ id: 'a' })]));
    mount();
    await screen.findByTestId('enquadres-row');
    const from = screen.getByTestId('enquadres-filter-from');
    await userEvent.clear(from);
    await userEvent.type(from, '2026-11-10');
    await userEvent.type(screen.getByTestId('enquadres-filter-search'), 'x{Enter}');
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/admin/enquadres?from=2026-11-10&to=2026-11-16&q=x'));
    expect(screen.queryByTestId('enquadres-range-error')).toBeNull();
  });

  it('🔴 Aplicar só com busca/status NÃO grava as datas da semana na URL; mudando uma data, grava as DUAS', async () => {
    api.listAll.mockResolvedValue(list([item({ id: 'a' })]));
    mount();
    await screen.findByTestId('enquadres-row');
    await userEvent.type(screen.getByTestId('enquadres-filter-search'), 'ENC-A');
    await userEvent.click(screen.getByTestId('enquadres-filter-apply'));
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/admin/enquadres?q=ENC-A'));
    const to = screen.getByTestId('enquadres-filter-to');
    await userEvent.clear(to);
    await userEvent.type(to, '2026-10-30');
    await userEvent.click(screen.getByTestId('enquadres-filter-apply'));
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/admin/enquadres?from=2026-10-26&to=2026-10-30&q=ENC-A'));
  });

  it('entrevistador sem seleção mostra "Todos" no próprio campo', async () => {
    api.listAll.mockResolvedValue(list([item({ id: 'a' })]));
    mount();
    await screen.findByTestId('enquadres-row');
    expect(within(screen.getByTestId('enquadres-filter-host')).getByText('Todos', { exact: true })).toBeInTheDocument();
  });
});
