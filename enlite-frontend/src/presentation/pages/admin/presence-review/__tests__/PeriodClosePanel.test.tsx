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
const api = { getQueue: vi.fn(), closePeriod: vi.fn(), requestPeriodReopen: vi.fn(), approvePeriodReopen: vi.fn() };
vi.mock('@infrastructure/http/AdminPresenceReviewApiService', async (orig) => ({
  ...(await orig<typeof import('@infrastructure/http/AdminPresenceReviewApiService')>()),
  AdminPresenceReviewApiService: {
    getQueue: (...a: unknown[]) => api.getQueue(...a),
    closePeriod: (...a: unknown[]) => api.closePeriod(...a),
    requestPeriodReopen: (...a: unknown[]) => api.requestPeriodReopen(...a),
    approvePeriodReopen: (...a: unknown[]) => api.approvePeriodReopen(...a),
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

async function abrir(cells: string[]): Promise<void> {
  postura([REVIEW, ...cells]);
  render(<PresenceReviewPage />);
  await screen.findByTestId('presence-empty');
}
const escolherMes = (): void => { fireEvent.change(screen.getByTestId('period-month'), { target: { value: '2026-11' } }); };

beforeEach(() => {
  Object.values(api).forEach((m) => m.mockReset());
  api.getQueue.mockResolvedValue({ country: 'AR', countries: ['AR'], items: [], nextCursor: null });
});

describe('fechar período — guarda de célula', () => {
  it('🔴 sem célula nenhuma: o painel do período não renderiza e a API do período nunca é chamada', async () => {
    await abrir([]);
    expect(screen.queryByTestId('period-panel')).not.toBeInTheDocument();
    expect(api.closePeriod).not.toHaveBeenCalled();
  });

  it('só `payroll_period:close`: vê o fechar, mas nenhum botão de reabrir', async () => {
    await abrir([CLOSE]);
    expect(await screen.findByTestId('period-close')).toBeInTheDocument();
    expect(screen.queryByTestId('period-reopen-request')).not.toBeInTheDocument();
    expect(screen.queryByTestId('period-reopen-approve')).not.toBeInTheDocument();
  });

  it('só `payroll_period:reopen`: vê pedir/aprovar a reabertura, mas não o fechar', async () => {
    await abrir([REOPEN]);
    expect(await screen.findByTestId('period-reopen-request')).toBeInTheDocument();
    expect(screen.getByTestId('period-reopen-approve')).toBeInTheDocument();
    expect(screen.queryByTestId('period-close')).not.toBeInTheDocument();
  });

  it('o painel não tem nenhuma ação sobre o medido: só os botões de fechar/reabrir', async () => {
    await abrir([CLOSE, REOPEN]);
    const painel = await screen.findByTestId('period-panel');
    const ids = within(painel).getAllByRole('button').map((b) => b.getAttribute('data-testid'));
    expect(ids.sort()).toEqual(['period-close', 'period-reopen-approve', 'period-reopen-request']);
  });
});

describe('fechar período — pendências', () => {
  it('sem mês escolhido o fechar fica desabilitado; com mês e SEM pendência, habilita e fecha (dia 1 do mês, país do ator)', async () => {
    api.closePeriod.mockResolvedValue({ country: 'AR', period: '2026-11-01', state: 'CLOSED', lines: 3 });
    await abrir([CLOSE]);
    expect(await screen.findByTestId('period-close')).toBeDisabled();
    escolherMes();
    expect(screen.getByTestId('period-close')).toBeEnabled();
    fireEvent.click(screen.getByTestId('period-close'));
    expect(await screen.findByTestId('period-closed')).toHaveTextContent('3');
    expect(api.closePeriod).toHaveBeenCalledWith('AR', '2026-11-01');
  });

  it('409 com pendência: lista as espécies com a contagem e os ids, e o fechar fica DESABILITADO', async () => {
    api.closePeriod.mockRejectedValue(new PeriodPendingError({ OCCURRENCE_OPEN: 2, PLACE_PENDING: 1 }, { OCCURRENCE_OPEN: [OCC1, OCC2], PLACE_PENDING: [OCC1] }));
    await abrir([CLOSE]);
    escolherMes();
    fireEvent.click(await screen.findByTestId('period-close'));
    const lista = await screen.findByTestId('period-pending');
    expect(within(screen.getByTestId('period-pending-OCCURRENCE_OPEN')).getByTestId('period-pending-count')).toHaveTextContent('2');
    expect(within(screen.getByTestId('period-pending-PLACE_PENDING')).getByTestId('period-pending-count')).toHaveTextContent('1');
    expect(lista).toHaveTextContent(OCC1);
    expect(lista).toHaveTextContent(OCC2);
    expect(screen.getByTestId('period-close')).toBeDisabled();
    expect(api.closePeriod).toHaveBeenCalledTimes(1);
  });

  it('"ya lo resolví" limpa a lista e o fechar volta a habilitar (a verdade continua do servidor, que recusa de novo se sobrar pendência)', async () => {
    api.closePeriod.mockRejectedValueOnce(new PeriodPendingError({ OCCURRENCE_OPEN: 1 }, { OCCURRENCE_OPEN: [OCC1] }));
    api.closePeriod.mockResolvedValueOnce({ country: 'AR', period: '2026-11-01', state: 'CLOSED', lines: 5 });
    await abrir([CLOSE]);
    escolherMes();
    fireEvent.click(await screen.findByTestId('period-close'));
    await screen.findByTestId('period-pending');
    fireEvent.click(screen.getByTestId('period-pending-retry'));
    expect(screen.queryByTestId('period-pending')).not.toBeInTheDocument();
    expect(screen.getByTestId('period-close')).toBeEnabled();
    fireEvent.click(screen.getByTestId('period-close'));
    expect(await screen.findByTestId('period-closed')).toBeInTheDocument();
  });

  it('trocar o mês limpa a lista de pendências do mês anterior', async () => {
    api.closePeriod.mockRejectedValue(new PeriodPendingError({ OCCURRENCE_OPEN: 1 }, { OCCURRENCE_OPEN: [OCC1] }));
    await abrir([CLOSE]);
    escolherMes();
    fireEvent.click(await screen.findByTestId('period-close'));
    await screen.findByTestId('period-pending');
    fireEvent.change(screen.getByTestId('period-month'), { target: { value: '2026-10' } });
    expect(screen.queryByTestId('period-pending')).not.toBeInTheDocument();
  });

  it('outros 409 (período já fechado) mostram o texto do código, não o genérico', async () => {
    api.closePeriod.mockRejectedValue(new ApiError({ success: false, error: 'PERIOD_NOT_OPEN', code: 'PERIOD_NOT_OPEN' }, 409));
    await abrir([CLOSE]);
    escolherMes();
    fireEvent.click(await screen.findByTestId('period-close'));
    expect(await screen.findByTestId('period-error')).toHaveTextContent('no está abierto');
  });
});

describe('reabrir período — duas etapas', () => {
  it('pedir a reabertura mostra "falta a aprovação de outra pessoa" e TRAVA o aprovar para quem acabou de pedir (nunca chama a API)', async () => {
    api.requestPeriodReopen.mockResolvedValue({ country: 'AR', period: '2026-11-01', state: 'REOPENING' });
    await abrir([REOPEN]);
    escolherMes();
    fireEvent.click(await screen.findByTestId('period-reopen-request'));
    expect(await screen.findByTestId('period-reopen-waiting')).toBeInTheDocument();
    expect(api.requestPeriodReopen).toHaveBeenCalledWith('AR', '2026-11-01');
    expect(screen.getByTestId('period-reopen-approve')).toBeDisabled();
    fireEvent.click(screen.getByTestId('period-reopen-approve'));
    expect(api.approvePeriodReopen).not.toHaveBeenCalled();
  });

  it('sem ter pedido nesta sessão, aprovar chama a API e mostra o período reaberto', async () => {
    api.approvePeriodReopen.mockResolvedValue({ country: 'AR', period: '2026-11-01', state: 'OPEN' });
    await abrir([REOPEN]);
    escolherMes();
    fireEvent.click(await screen.findByTestId('period-reopen-approve'));
    expect(await screen.findByTestId('period-reopened')).toBeInTheDocument();
    expect(api.approvePeriodReopen).toHaveBeenCalledWith('AR', '2026-11-01');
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
