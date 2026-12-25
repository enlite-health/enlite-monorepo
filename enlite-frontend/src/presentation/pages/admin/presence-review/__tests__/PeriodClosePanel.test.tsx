/**
 * Fechar e reabrir o período no painel (spec 126 F8, T806): guarda de célula (`payroll_period:close` / `payroll_period:reopen`, uma não serve à outra), o fechar
 * DESABILITADO enquanto o servidor listar pendência (ids e contagens por espécie) e HABILITADO sem nenhuma, a reabertura em duas etapas (quem pediu não aprova)
 * e NENHUMA ação sobre o medido. Texto REAL em es. Fixtures neutras: nenhum nome, nota ou uid real.
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import i18next from 'i18next';
import esJson from '@infrastructure/i18n/locales/es.json';
import ptJson from '@infrastructure/i18n/locales/pt-BR.json';
import { PresenceReviewPage } from '../PresenceReviewPage';
import { ApiError } from '@infrastructure/http/ApiError';
import { useAdminAuthStore } from '@presentation/stores/adminAuthStore';
import type { AuthzContract } from '@domain/entities/Authz';
import { PeriodPendingError } from '@infrastructure/http/AdminPresenceReviewApiService';

const h = vi.hoisted(() => ({ t: (k: string): string => k }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (k: string, o?: Record<string, unknown>) => (h.t as (k: string, o?: unknown) => string)(k, o), i18n: { language: 'es' } }) }));
vi.mock('@infrastructure/services/FirebaseAuthService', () => ({
  FirebaseAuthService: vi.fn().mockImplementation(() => ({ getIdToken: vi.fn().mockResolvedValue('t') })),
}));
const api = { getQueue: vi.fn(), closePeriod: vi.fn(), requestPeriodReopen: vi.fn(), approvePeriodReopen: vi.fn(), getPeriodState: vi.fn(), getPendingAdjustments: vi.fn() };
vi.mock('@infrastructure/http/AdminPresenceReviewApiService', async (orig) => ({
  ...(await orig<typeof import('@infrastructure/http/AdminPresenceReviewApiService')>()),
  AdminPresenceReviewApiService: {
    getQueue: (...a: unknown[]) => api.getQueue(...a),
    closePeriod: (...a: unknown[]) => api.closePeriod(...a),
    requestPeriodReopen: (...a: unknown[]) => api.requestPeriodReopen(...a),
    approvePeriodReopen: (...a: unknown[]) => api.approvePeriodReopen(...a),
    getPeriodState: (...a: unknown[]) => api.getPeriodState(...a),
    getPendingAdjustments: (...a: unknown[]) => api.getPendingAdjustments(...a),
  },
}));

beforeAll(async () => {
  const i18n = i18next.createInstance();
  await i18n.init({ lng: 'es', resources: { es: { translation: esJson } }, interpolation: { escapeValue: false } });
  h.t = i18n.t.bind(i18n) as never;
});

const ME = 'actor-a';
const OCC1 = '11111111-1111-4111-8111-111111111111';
const OCC2 = '22222222-2222-4222-8222-222222222222';
const REVIEW = 'presence_exception:review';
const CLOSE = 'payroll_period:close';
const REOPEN = 'payroll_period:reopen';

function postura(cells: string[]): void {
  useAdminAuthStore.setState({
    authzStatus: 'ready',
    authz: { uid: ME, tenantId: 't', status: 'ACTIVE', permissions: cells, countries: ['AR'], groups: [], features: {}, enforcement: 'on' } as AuthzContract,
  });
}

const DECIDE = 'presence_time:decide';
const estado = (over: Record<string, unknown> = {}) => ({
  country: 'AR', period: '2026-11-01', state: 'OPEN', closedAt: null, lineCount: null, reopenRequestedAt: null, reopenRequestedByName: null, isRequester: false, ...over,
});

async function abrir(cells: string[]): Promise<void> {
  postura([REVIEW, ...cells]);
  render(<PresenceReviewPage />);
  await screen.findByTestId('presence-empty');
  const aba = screen.queryByTestId('presence-tab-period');
  if (aba) fireEvent.click(aba);
}
const escolherMes = (m = '2026-11'): void => { fireEvent.change(screen.getByTestId('period-month'), { target: { value: m } }); };

beforeEach(() => {
  Object.values(api).forEach((m) => m.mockReset());
  api.getQueue.mockResolvedValue({ country: 'AR', countries: ['AR'], items: [], nextCursor: null });
  api.getPendingAdjustments.mockResolvedValue({ country: 'AR', countries: ['AR'], items: [] });
  api.getPeriodState.mockResolvedValue(estado());
});

describe('fechar período — guarda de célula', () => {
  it('🔴 sem célula nenhuma: nem aba nem painel do período, e a API do período nunca é chamada', async () => {
    await abrir([]);
    expect(screen.queryByTestId('presence-tab-period')).not.toBeInTheDocument();
    expect(screen.queryByTestId('period-panel')).not.toBeInTheDocument();
    expect(api.closePeriod).not.toHaveBeenCalled();
    expect(api.getPeriodState).not.toHaveBeenCalled();
  });

  it('o Cierre del mes é ABA própria: não aparece embaixo da fila', async () => {
    postura([REVIEW, CLOSE]);
    render(<PresenceReviewPage />);
    await screen.findByTestId('presence-empty');
    expect(screen.queryByTestId('period-panel')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('presence-tab-period'));
    expect(await screen.findByTestId('period-panel')).toBeInTheDocument();
    expect(screen.getByTestId('presence-tab-period')).toHaveTextContent('Cierre del mes');
  });

  it('só `payroll_period:close`: vê o fechar, mas nenhum botão de reabrir', async () => {
    await abrir([CLOSE]);
    expect(await screen.findByTestId('period-close')).toBeInTheDocument();
    expect(screen.queryByTestId('period-reopen-request')).not.toBeInTheDocument();
    expect(screen.queryByTestId('period-reopen-approve')).not.toBeInTheDocument();
  });

  it('só `payroll_period:reopen`: vê pedir/aprovar a reabertura, não o fechar, e não lê o estado (a rota de estado pede a célula de fechar)', async () => {
    await abrir([REOPEN]);
    escolherMes();
    expect(await screen.findByTestId('period-reopen-request')).toBeInTheDocument();
    expect(screen.getByTestId('period-reopen-approve')).toBeInTheDocument();
    expect(screen.queryByTestId('period-close')).not.toBeInTheDocument();
    expect(api.getPeriodState).not.toHaveBeenCalled();
  });

  it('o painel não tem nenhuma ação sobre o medido: mês fechado = só fechar (desabilitado) e pedir reabertura', async () => {
    api.getPeriodState.mockResolvedValue(estado({ state: 'CLOSED', lineCount: 128 }));
    await abrir([CLOSE, REOPEN]);
    escolherMes();
    await screen.findByTestId('period-closed-badge');
    const ids = within(screen.getByTestId('period-panel')).getAllByRole('button').map((b) => b.getAttribute('data-testid'));
    expect(ids.sort()).toEqual(['period-close', 'period-reopen-request']);
  });
});

describe('fechar período — estado do servidor', () => {
  it('🔴 CLOSED vem da API: selo "Cerrado · 128 líneas", fechar desabilitado, só "Pedir reapertura"', async () => {
    api.getPeriodState.mockResolvedValue(estado({ state: 'CLOSED', lineCount: 128, closedAt: '2026-12-01T15:00:00.000Z' }));
    await abrir([CLOSE, REOPEN]);
    escolherMes('2026-10');
    expect(await screen.findByTestId('period-closed-badge')).toHaveTextContent('Cerrado · 128 líneas');
    expect(api.getPeriodState).toHaveBeenCalledWith('AR', '2026-10-01');
    expect(screen.getByTestId('period-close')).toBeDisabled();
    expect(screen.getByTestId('period-reopen-request')).toBeEnabled();
    expect(screen.queryByTestId('period-reopen-approve')).not.toBeInTheDocument();
  });

  it('🔴 reabertura pedida por OUTRA pessoa: diz quem e quando, e o aprovar habilita e chama a API', async () => {
    api.getPeriodState.mockResolvedValue(estado({ state: 'REOPENING', closedAt: '2026-12-01T15:00:00.000Z', reopenRequestedAt: '2026-12-02T15:00:00.000Z', reopenRequestedByName: 'Mengano Ejemplo' }));
    api.approvePeriodReopen.mockResolvedValue({ country: 'AR', period: '2026-11-01', state: 'OPEN' });
    await abrir([CLOSE, REOPEN]);
    escolherMes();
    expect(await screen.findByTestId('period-reopen-requested')).toHaveTextContent('Mes cerrado el 01/12 · Reapertura pedida por Mengano Ejemplo el 02/12 — esperando otra persona');
    expect(screen.queryByTestId('period-reopen-request')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('period-reopen-approve'));
    expect(await screen.findByTestId('period-reopened')).toBeInTheDocument();
    expect(api.approvePeriodReopen).toHaveBeenCalledWith('AR', '2026-11-01');
  });

  it('🔴 quem pediu (isRequester do servidor) vê o aprovar DESABILITADO e o clique não chama a API', async () => {
    api.getPeriodState.mockResolvedValue(estado({ state: 'REOPENING', reopenRequestedAt: '2026-12-02T15:00:00.000Z', isRequester: true }));
    await abrir([CLOSE, REOPEN]);
    escolherMes();
    await screen.findByTestId('period-reopen-requested');
    expect(screen.getByTestId('period-reopen-approve')).toBeDisabled();
    expect(screen.getByTestId('period-reopen-own')).toHaveTextContent('otra persona');
    fireEvent.click(screen.getByTestId('period-reopen-approve'));
    expect(api.approvePeriodReopen).not.toHaveBeenCalled();
  });

  it('sem nome resolvível de quem pediu: "otra persona"', async () => {
    api.getPeriodState.mockResolvedValue(estado({ state: 'REOPENING', reopenRequestedAt: '2026-12-02T15:00:00.000Z' }));
    await abrir([CLOSE, REOPEN]);
    escolherMes();
    expect(await screen.findByTestId('period-reopen-requested')).toHaveTextContent('Reapertura pedida por otra persona el 02/12');
  });

  it('pedir a reabertura relê o estado do servidor (read-back), sem simular nada local', async () => {
    api.getPeriodState.mockResolvedValueOnce(estado({ state: 'CLOSED', lineCount: 3 }));
    api.getPeriodState.mockResolvedValue(estado({ state: 'REOPENING', isRequester: true }));
    api.requestPeriodReopen.mockResolvedValue({ country: 'AR', period: '2026-11-01', state: 'REOPENING' });
    await abrir([CLOSE, REOPEN]);
    escolherMes();
    fireEvent.click(await screen.findByTestId('period-reopen-request'));
    expect(await screen.findByTestId('period-reopen-waiting')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId('period-reopen-approve')).toBeDisabled());
    expect(api.getPeriodState).toHaveBeenCalledTimes(2);
  });
});

describe('fechar período — pendências', () => {
  it('sem mês escolhido o fechar fica desabilitado; com mês e estado OPEN, habilita e fecha (dia 1 do mês, país do ator)', async () => {
    api.closePeriod.mockResolvedValue({ country: 'AR', period: '2026-11-01', state: 'CLOSED', lines: 3 });
    await abrir([CLOSE]);
    expect(await screen.findByTestId('period-close')).toBeDisabled();
    escolherMes();
    await waitFor(() => expect(screen.getByTestId('period-close')).toBeEnabled());
    fireEvent.click(screen.getByTestId('period-close'));
    expect(await screen.findByTestId('period-closed')).toHaveTextContent('3');
    expect(api.closePeriod).toHaveBeenCalledWith('AR', '2026-11-01');
  });

  it('🔴 409 com pendência: aviso vermelho; lugar e ajuste viram LINK, turno aberto é só texto com a contagem; o fechar fica DESABILITADO', async () => {
    api.closePeriod.mockRejectedValue(new PeriodPendingError({ OCCURRENCE_OPEN: 2, PLACE_PENDING: 3, ADJUSTMENT_UNDECIDED: 1 }, { OCCURRENCE_OPEN: [OCC1, OCC2], PLACE_PENDING: [OCC1] }));
    await abrir([CLOSE]);
    escolherMes();
    await waitFor(() => expect(screen.getByTestId('period-close')).toBeEnabled());
    fireEvent.click(screen.getByTestId('period-close'));
    const lista = await screen.findByTestId('period-pending');
    expect(lista).toHaveTextContent('No se puede cerrar: hay pendientes');
    expect(within(screen.getByTestId('period-pending-PLACE_PENDING')).getByTestId('period-pending-link')).toHaveTextContent('Excepciones de lugar: 3');
    expect(within(screen.getByTestId('period-pending-ADJUSTMENT_UNDECIDED')).getByTestId('period-pending-link')).toHaveTextContent('Ajustes sin decidir: 1');
    const turno = screen.getByTestId('period-pending-OCCURRENCE_OPEN');
    expect(within(turno).queryByRole('button')).toBeNull();
    expect(within(turno).getByTestId('period-pending-count')).toHaveTextContent('Turnos abiertos: 2');
    expect(screen.getByTestId('period-close')).toBeDisabled();
    expect(api.closePeriod).toHaveBeenCalledTimes(1);
  });

  it('🔴 o link de lugar leva à aba Pendientes filtrada por exceção de lugar; o de ajuste, à aba de ajustes', async () => {
    api.closePeriod.mockRejectedValue(new PeriodPendingError({ PLACE_PENDING: 1, ADJUSTMENT_UNDECIDED: 1 }, {}));
    await abrir([CLOSE, DECIDE]);
    escolherMes();
    await waitFor(() => expect(screen.getByTestId('period-close')).toBeEnabled());
    fireEvent.click(screen.getByTestId('period-close'));
    fireEvent.click(within(await screen.findByTestId('period-pending-PLACE_PENDING')).getByTestId('period-pending-link'));
    await waitFor(() => expect(api.getQueue).toHaveBeenLastCalledWith({ country: 'AR', kind: 'EXCEPTION_PENDING' }));
    expect(screen.getByTestId('presence-tab-queue')).toHaveAttribute('aria-selected', 'true');
    fireEvent.click(screen.getByTestId('presence-tab-period'));
    escolherMes();
    await waitFor(() => expect(screen.getByTestId('period-close')).toBeEnabled());
    fireEvent.click(screen.getByTestId('period-close'));
    fireEvent.click(within(await screen.findByTestId('period-pending-ADJUSTMENT_UNDECIDED')).getByTestId('period-pending-link'));
    expect(await screen.findByTestId('adjustments-panel')).toBeInTheDocument();
    expect(screen.getByTestId('presence-tab-adjustments')).toHaveAttribute('aria-selected', 'true');
  });

  it('trocar o mês limpa a lista de pendências do mês anterior', async () => {
    api.closePeriod.mockRejectedValue(new PeriodPendingError({ OCCURRENCE_OPEN: 1 }, { OCCURRENCE_OPEN: [OCC1] }));
    await abrir([CLOSE]);
    escolherMes();
    await waitFor(() => expect(screen.getByTestId('period-close')).toBeEnabled());
    fireEvent.click(screen.getByTestId('period-close'));
    await screen.findByTestId('period-pending');
    escolherMes('2026-10');
    expect(screen.queryByTestId('period-pending')).not.toBeInTheDocument();
  });

  it('outros 409 (período já fechado) mostram o texto do código, não o genérico', async () => {
    api.closePeriod.mockRejectedValue(new ApiError({ success: false, error: 'PERIOD_NOT_OPEN', code: 'PERIOD_NOT_OPEN' }, 409));
    await abrir([CLOSE]);
    escolherMes();
    await waitFor(() => expect(screen.getByTestId('period-close')).toBeEnabled());
    fireEvent.click(screen.getByTestId('period-close'));
    expect(await screen.findByTestId('period-error')).toHaveTextContent('no está abierto');
  });

  it('o servidor recusa o mesmo uid (409 REOPEN_SAME_ACTOR): a tela diz que a aprovação é de outra pessoa e NÃO mostra reaberto', async () => {
    api.approvePeriodReopen.mockRejectedValue(new ApiError({ success: false, error: 'REOPEN_SAME_ACTOR', code: 'REOPEN_SAME_ACTOR' }, 409));
    await abrir([REOPEN]);
    escolherMes();
    fireEvent.click(await screen.findByTestId('period-reopen-approve'));
    await waitFor(() => expect(screen.getByTestId('period-error')).toHaveTextContent('otra persona'));
    expect(screen.queryByTestId('period-reopened')).not.toBeInTheDocument();
  });
});

describe('i18n do painel do período', () => {
  const folhas = (o: unknown, p = ''): string[] =>
    Object.entries(o as Record<string, unknown>).flatMap(([k, v]) => (typeof v === 'object' && v ? folhas(v, `${p}${k}.`) : [`${p}${k}`]));

  it('es e pt-BR têm as MESMAS chaves em `adminPresenceTime.period` e nas de erro do período', () => {
    const es = esJson.adminPresenceTime as unknown as Record<string, unknown>;
    const pt = ptJson.adminPresenceTime as unknown as Record<string, unknown>;
    expect(folhas(es.period).length).toBeGreaterThan(10);
    expect(folhas(pt.period).sort()).toEqual(folhas(es.period).sort());
    for (const code of ['PERIOD_NOT_OPEN', 'PERIOD_NOT_CLOSED', 'REOPEN_SAME_ACTOR', 'REOPEN_NOT_REQUESTED']) {
      expect((es.errors as Record<string, string>)[code]).toBeTruthy();
      expect((pt.errors as Record<string, string>)[code]).toBeTruthy();
    }
  });
});
