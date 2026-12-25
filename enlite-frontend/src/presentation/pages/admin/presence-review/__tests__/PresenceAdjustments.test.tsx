/**
 * Ajuste de hora no painel (spec 126 F6, T603): a aba "Ajustes pendentes" e o diálogo "Lançar ajuste" com guarda de célula, o aprovar travado para quem
 * lançou, `OTHER` que exige texto e o espelho SEM nenhum controle sobre o medido. Texto REAL em es. Fixtures neutras: nenhum nome, nota ou uid reais.
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import i18next from 'i18next';
import esJson from '@infrastructure/i18n/locales/es.json';
import { PresenceReviewPage } from '../PresenceReviewPage';
import { ApiError } from '@infrastructure/http/ApiError';
import { useAdminAuthStore } from '@presentation/stores/adminAuthStore';
import type { AuthzContract } from '@domain/entities/Authz';
import type { PendingAdjustment, PresenceReviewItem, TimeMirror } from '@infrastructure/http/AdminPresenceReviewApiService';

const h = vi.hoisted(() => ({ t: (k: string): string => k }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (k: string, o?: Record<string, unknown>) => (h.t as (k: string, o?: unknown) => string)(k, o), i18n: { language: 'es' } }) }));
vi.mock('@infrastructure/services/FirebaseAuthService', () => ({
  FirebaseAuthService: vi.fn().mockImplementation(() => ({ getIdToken: vi.fn().mockResolvedValue('t') })),
}));
const api = { getQueue: vi.fn(), decide: vi.fn(), getPendingAdjustments: vi.fn(), requestAdjustment: vi.fn(), decideAdjustment: vi.fn(), getTimeMirror: vi.fn(), getWorkerShifts: vi.fn() };
const workers = { listWorkers: vi.fn() };
vi.mock('@infrastructure/http/AdminWorkerListApiService', () => ({ AdminWorkerListApiService: { listWorkers: (...a: unknown[]) => workers.listWorkers(...a) } }));
vi.mock('@infrastructure/http/AdminPresenceReviewApiService', async (orig) => ({
  ...(await orig<typeof import('@infrastructure/http/AdminPresenceReviewApiService')>()),
  AdminPresenceReviewApiService: {
    getQueue: (...a: unknown[]) => api.getQueue(...a),
    decide: (...a: unknown[]) => api.decide(...a),
    getPendingAdjustments: (...a: unknown[]) => api.getPendingAdjustments(...a),
    requestAdjustment: (...a: unknown[]) => api.requestAdjustment(...a),
    decideAdjustment: (...a: unknown[]) => api.decideAdjustment(...a),
    getTimeMirror: (...a: unknown[]) => api.getTimeMirror(...a),
    getWorkerShifts: (...a: unknown[]) => api.getWorkerShifts(...a),
  },
}));

beforeAll(async () => {
  const i18n = i18next.createInstance();
  await i18n.init({ lng: 'es', resources: { es: { translation: esJson } }, interpolation: { escapeValue: false } });
  h.t = i18n.t.bind(i18n) as never;
});

const ME = 'actor-a';
const OTHER_ACTOR = 'actor-b';
const ID1 = '11111111-1111-4111-8111-111111111111';
const ID2 = '22222222-2222-4222-8222-222222222222';
const ID3 = '33333333-3333-4333-8333-333333333333';

function postura(cells: string[]): void {
  useAdminAuthStore.setState({
    authzStatus: 'ready',
    authz: { uid: ME, tenantId: 't', status: 'ACTIVE', permissions: cells, countries: ['AR'], groups: [], features: {}, enforcement: 'on' } as AuthzContract,
  });
}
const REVIEW = 'presence_exception:review';
const REQUEST = 'presence_time:request';
const DECIDE = 'presence_time:decide';

const pend = (over: Partial<PendingAdjustment> = {}): PendingAdjustment => ({
  adjustmentId: ID1, occurrenceId: ID2, workerId: ID3, country: 'AR', onDate: '2026-11-25', adjustedFrom: '2026-11-25T11:00:00.000Z', adjustedTo: '2026-11-25T15:00:00.000Z',
  reasonCode: 'FORGOT_CHECK_OUT', note: null, requestedByUid: OTHER_ACTOR, receivedAt: '2026-11-26T10:00:00.000Z',
  workerName: 'Fulana Prueba', caseNumber: 1234, startTime: '08:00', endTime: '16:00', requestedByName: null, ...over,
});
const MIRROR: TimeMirror = {
  occurrenceId: ID2, asOf: '2026-11-26T10:00:00.000Z', countedSeconds: 14400, incomplete: 'NONE',
  lines: [
    { type: 'MEASURED', from: '2026-11-25T11:00:00.000Z', to: '2026-11-25T14:00:00.000Z', state: 'COUNTED', counts: true },
    { type: 'EXTENSION', from: '2026-11-25T14:00:00.000Z', to: null, state: 'OPEN', counts: false },
    { type: 'ADJUSTMENT', from: '2026-11-25T14:00:00.000Z', to: '2026-11-25T15:00:00.000Z', state: 'PENDING', counts: false },
  ],
};

async function abrirAbaAjustes(): Promise<void> {
  render(<PresenceReviewPage />);
  fireEvent.click(await screen.findByTestId('presence-tab-adjustments'));
}

beforeEach(() => {
  Object.values(api).forEach((m) => m.mockReset());
  workers.listWorkers.mockReset();
  workers.listWorkers.mockResolvedValue({ data: [{ id: ID3, name: 'Fulana Prueba' }], total: 1 });
  api.getWorkerShifts.mockResolvedValue([{ occurrenceId: ID2, slotId: ID1, start: '08:00', end: '16:00', caseNumber: 1234 }]);
  api.getQueue.mockResolvedValue({ country: 'AR', countries: ['AR'], items: [], nextCursor: null });
  api.getPendingAdjustments.mockResolvedValue({ country: 'AR', countries: ['AR'], items: [] });
});

describe('ajuste de hora — guarda de célula', () => {
  it('🔴 sem célula de ajuste não renderiza aba nem botão de lançar, e não chama a API de ajustes', async () => {
    postura([REVIEW]);
    render(<PresenceReviewPage />);
    await screen.findByTestId('presence-empty');
    expect(screen.queryByTestId('presence-tab-adjustments')).not.toBeInTheDocument();
    expect(screen.queryByTestId('adjustment-open')).not.toBeInTheDocument();
    expect(api.getPendingAdjustments).not.toHaveBeenCalled();
  });

  it('só `presence_time:request`: lança, mas não vê a aba; só `presence_time:decide`: vê a aba, mas não lança', async () => {
    postura([REVIEW, REQUEST]);
    const { unmount } = render(<PresenceReviewPage />);
    expect(await screen.findByTestId('adjustment-open')).toBeInTheDocument();
    expect(screen.queryByTestId('presence-tab-adjustments')).not.toBeInTheDocument();
    unmount();
    postura([REVIEW, DECIDE]);
    render(<PresenceReviewPage />);
    expect(await screen.findByTestId('presence-tab-adjustments')).toBeInTheDocument();
    expect(screen.queryByTestId('adjustment-open')).not.toBeInTheDocument();
    // a aba mostra a contagem antes de abrir: a lista é lida já na entrada
    await waitFor(() => expect(screen.getByTestId('presence-tab-adjustments')).toHaveTextContent('Ajustes por aprobar (0)'));
    expect(api.getPendingAdjustments).toHaveBeenCalledTimes(1);
  });
});

describe('ajuste de hora — aprovar e recusar', () => {
  beforeEach(() => postura([REVIEW, DECIDE]));

  it('🔴 o solicitante não vê aprovar nem recusar habilitado no próprio ajuste; o de outra pessoa sim', async () => {
    api.getPendingAdjustments.mockResolvedValue({
      country: 'AR', countries: ['AR'], items: [pend({ adjustmentId: ID1, requestedByUid: ME }), pend({ adjustmentId: ID2, requestedByUid: OTHER_ACTOR })],
    });
    await abrirAbaAjustes();
    const rows = await screen.findAllByTestId('adjustment-row');
    expect(rows).toHaveLength(2);
    expect(within(rows[0]).getByTestId('adjustment-approve')).toBeDisabled();
    expect(within(rows[0]).getByTestId('adjustment-refuse')).toBeDisabled();
    expect(within(rows[0]).getByTestId('adjustment-own-notice')).toHaveTextContent('otra persona');
    expect(within(rows[1]).getByTestId('adjustment-approve')).toBeEnabled();
    expect(within(rows[1]).getByTestId('adjustment-refuse')).toBeEnabled();
    fireEvent.click(within(rows[0]).getByTestId('adjustment-approve'));
    expect(api.decideAdjustment).not.toHaveBeenCalled();
  });

  it('aprovar o de outra pessoa decide com o estado e RELÊ a lista (read-back)', async () => {
    api.getPendingAdjustments.mockResolvedValueOnce({ country: 'AR', countries: ['AR'], items: [pend()] });
    api.getPendingAdjustments.mockResolvedValue({ country: 'AR', countries: ['AR'], items: [] });
    api.decideAdjustment.mockResolvedValue({ adjustmentId: ID1, state: 'APPROVED' });
    await abrirAbaAjustes();
    fireEvent.click(await screen.findByTestId('adjustment-approve'));
    await waitFor(() => expect(api.decideAdjustment).toHaveBeenCalledWith(ID1, 'APPROVED'));
    expect(await screen.findByTestId('adjustment-empty')).toHaveTextContent('No hay ajustes pendientes.');
    expect(api.getPendingAdjustments).toHaveBeenCalledTimes(2);
  });

  it('recusar manda REFUSED; o 409 do servidor vira o texto de "no podés decidir el tuyo"', async () => {
    api.getPendingAdjustments.mockResolvedValue({ country: 'AR', countries: ['AR'], items: [pend()] });
    api.decideAdjustment.mockRejectedValue(new ApiError({ success: false, error: 'x', code: 'ADJUSTMENT_SAME_ACTOR' }, 409));
    await abrirAbaAjustes();
    fireEvent.click(await screen.findByTestId('adjustment-refuse'));
    await waitFor(() => expect(api.decideAdjustment).toHaveBeenCalledWith(ID1, 'REFUSED'));
    expect(await screen.findByTestId('adjustment-decision-error')).toHaveTextContent('No podés decidir un ajuste que lanzaste vos.');
  });

  it('🔴 sem controle algum sobre o medido: a linha MEASURED do espelho não tem botão, link, campo, role nem tabindex — e o espelho nunca mostra nota', async () => {
    api.getPendingAdjustments.mockResolvedValue({ country: 'AR', countries: ['AR'], items: [pend({ note: 'texto neutro' })] });
    api.getTimeMirror.mockResolvedValue(MIRROR);
    await abrirAbaAjustes();
    fireEvent.click(await screen.findByTestId('adjustment-mirror-toggle'));
    const lines = await screen.findAllByTestId('adjustment-mirror-line');
    expect(api.getTimeMirror).toHaveBeenCalledWith(ID2);
    expect(lines.map((l) => l.getAttribute('data-type'))).toEqual(['MEASURED', 'EXTENSION', 'ADJUSTMENT']); // não vazio: a linha medida existe
    const medido = lines.filter((l) => l.getAttribute('data-type') === 'MEASURED');
    expect(medido).toHaveLength(1);
    for (const l of medido) {
      expect(l.querySelectorAll('button, a, input, select, textarea, summary, [role], [tabindex], [contenteditable], [onclick]')).toHaveLength(0);
      expect(l.closest('button, a, [role="button"], [role="menuitem"]')).toBeNull();
    }
    expect(screen.getByTestId('adjustment-mirror-total')).toHaveTextContent('Cuenta: 4 h 0 min');
    expect(within(screen.getByTestId('adjustment-mirror')).queryByText('texto neutro')).not.toBeInTheDocument();
    // nenhum botão da tela age sobre o medido: as únicas ações da linha da aba são ver espelho, aprobar e rechazar (do AJUSTE)
    expect(within(screen.getByTestId('adjustment-row')).getAllByRole('button').map((b) => b.getAttribute('data-testid'))).toEqual([
      'adjustment-mirror-toggle', 'adjustment-approve', 'adjustment-refuse',
    ]);
  });

  it('espelho de ocorrência sem marcação (404) diz isso, sem código cru', async () => {
    api.getPendingAdjustments.mockResolvedValue({ country: 'AR', countries: ['AR'], items: [pend()] });
    api.getTimeMirror.mockRejectedValue(new ApiError({ success: false, error: 'x', code: 'OCCURRENCE_NOT_FOUND' }, 404));
    await abrirAbaAjustes();
    fireEvent.click(await screen.findByTestId('adjustment-mirror-toggle'));
    expect(await screen.findByTestId('adjustment-mirror-error')).toHaveTextContent('Ese turno no tiene marcaciones ni ajustes.');
  });
});

describe('ajuste de hora — lançar', () => {
  beforeEach(() => postura([REVIEW, REQUEST, DECIDE]));

  /** Como a pessoa: busca a prestadora pelo nome, escolhe o dia e o turno daquele dia (nenhum identificador digitado). */
  const escolherPrestadoraDiaTurno = async () => {
    fireEvent.click(screen.getByTestId('adjustment-worker'));
    await userEvent.type(screen.getByTestId('adjustment-worker-search'), 'fulana');
    await waitFor(() => expect(workers.listWorkers).toHaveBeenCalledWith({ search: 'fulana', limit: '20' }));
    fireEvent.click(await waitFor(() => { const o = document.querySelector(`[role="option"][data-value="${ID3}"] button`); if (!o) throw new Error('sem opção'); return o; }));
    fireEvent.change(screen.getByTestId('adjustment-date'), { target: { value: '2026-11-25' } });
    await waitFor(() => expect(api.getWorkerShifts).toHaveBeenCalledWith({ workerId: ID3, date: '2026-11-25', country: 'AR' }));
  };
  const preencher = async (over: { from?: string; to?: string } = {}) => {
    await escolherPrestadoraDiaTurno();
    await waitFor(() => expect(screen.getByTestId('adjustment-shift')).toBeEnabled());
    fireEvent.click(screen.getByTestId('adjustment-shift'));
    fireEvent.click(document.querySelector(`[role="option"][data-value="${ID2}"] button`)!);
    fireEvent.change(screen.getByTestId('adjustment-from'), { target: { value: over.from ?? '2026-11-25T08:00' } });
    fireEvent.change(screen.getByTestId('adjustment-to'), { target: { value: over.to ?? '2026-11-25T12:00' } });
  };
  const abrir = async () => {
    render(<PresenceReviewPage />);
    fireEvent.click(await screen.findByTestId('adjustment-open'));
    await screen.findByTestId('adjustment-dialog');
  };

  it('🔴 `OTHER` exige texto: sem texto o botão fica desabilitado; o texto tem contador, teto de 280 e aviso de saúde', async () => {
    await abrir();
    await preencher();
    expect(screen.getByTestId('adjustment-submit')).toBeEnabled();
    expect(screen.queryByTestId('adjustment-note')).not.toBeInTheDocument(); // o texto só existe com OTHER
    fireEvent.click(screen.getByTestId('adjustment-reason'));
    fireEvent.click(document.querySelector('[role="option"][data-value="OTHER"] button')!);
    expect(screen.getByTestId('adjustment-submit')).toBeDisabled();
    expect(screen.getByTestId('adjustment-hint')).toHaveTextContent('Con "Otro motivo" el detalle es obligatorio.');
    expect(screen.getByTestId('adjustment-health-warning')).toHaveTextContent('No escribas datos de salud.');
    expect(screen.getByTestId('adjustment-note')).toHaveAttribute('maxlength', '280');
    await userEvent.type(screen.getByTestId('adjustment-note'), '   ');
    expect(screen.getByTestId('adjustment-submit')).toBeDisabled(); // só espaço não vale
    await userEvent.type(screen.getByTestId('adjustment-note'), 'texto neutro');
    expect(screen.getByTestId('adjustment-note-counter')).toHaveTextContent('15/280');
    expect(screen.getByTestId('adjustment-submit')).toBeEnabled();
  });

  it('o trecho é de no máximo 16 h: 17 h bloqueia, 16 h passa; fim antes do início bloqueia', async () => {
    await abrir();
    await preencher({ from: '2026-11-25T01:00', to: '2026-11-25T18:00' });
    expect(screen.getByTestId('adjustment-submit')).toBeDisabled();
    expect(screen.getByTestId('adjustment-hint')).toHaveTextContent('El ajuste no puede pasar de 16 horas.');
    fireEvent.change(screen.getByTestId('adjustment-to'), { target: { value: '2026-11-25T17:00' } });
    expect(screen.getByTestId('adjustment-submit')).toBeEnabled();
    fireEvent.change(screen.getByTestId('adjustment-to'), { target: { value: '2026-11-25T00:30' } });
    expect(screen.getByTestId('adjustment-submit')).toBeDisabled();
    expect(screen.getByTestId('adjustment-hint')).toHaveTextContent('posterior');
  });

  it('lançar manda o corpo sem uid, com texto SÓ em OTHER; fecha, avisa e relê os pendentes', async () => {
    api.requestAdjustment.mockResolvedValue({ adjustmentId: ID1, state: 'PENDING' });
    await abrir();
    await preencher();
    fireEvent.click(screen.getByTestId('adjustment-submit'));
    await waitFor(() => expect(api.requestAdjustment).toHaveBeenCalledTimes(1));
    const body = api.requestAdjustment.mock.calls[0][0] as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(['adjustedFrom', 'adjustedTo', 'adjustmentId', 'country', 'note', 'occurrenceId', 'onDate', 'reason', 'slotId', 'workerId']);
    expect(body).toMatchObject({ occurrenceId: ID2, slotId: ID1, workerId: ID3, country: 'AR', onDate: '2026-11-25', reason: 'FORGOT_CHECK_IN', note: null });
    expect(new Date(body.adjustedTo as string).getTime() - new Date(body.adjustedFrom as string).getTime()).toBe(4 * 3_600_000);
    expect(await screen.findByTestId('adjustment-launched')).toHaveTextContent('Ajuste lanzado');
    expect(screen.queryByTestId('adjustment-dialog')).not.toBeInTheDocument();
  });

  it('🔴 sin fila não pede identificador: prestadora por nome → dia → turno ("Caso EN1234 · 08:00–16:00"); só então Lanzar, e o corpo leva os ids do turno escolhido', async () => {
    api.requestAdjustment.mockResolvedValue({ adjustmentId: ID1, state: 'PENDING' });
    await abrir();
    for (const tid of ['adjustment-occurrence', 'adjustment-slot']) expect(screen.queryByTestId(tid)).toBeNull();
    expect(screen.getByTestId('adjustment-submit')).toBeDisabled();
    expect(screen.getByTestId('adjustment-hint')).toHaveTextContent('Elegí la prestadora.');
    await escolherPrestadoraDiaTurno();
    expect(api.getWorkerShifts).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.getByTestId('adjustment-shift')).toBeEnabled());
    fireEvent.click(screen.getByTestId('adjustment-shift'));
    expect(document.querySelector(`[role="option"][data-value="${ID2}"]`)).toHaveTextContent('Caso EN1234 · 08:00–16:00');
    expect(screen.getByTestId('adjustment-submit')).toBeDisabled(); // falta escolher o turno
    expect(screen.getByTestId('adjustment-hint')).toHaveTextContent('Elegí el turno.');
    fireEvent.click(document.querySelector(`[role="option"][data-value="${ID2}"] button`)!);
    fireEvent.change(screen.getByTestId('adjustment-from'), { target: { value: '2026-11-25T08:00' } });
    fireEvent.change(screen.getByTestId('adjustment-to'), { target: { value: '2026-11-25T12:00' } });
    expect(screen.getByTestId('adjustment-submit')).toBeEnabled();
    fireEvent.click(screen.getByTestId('adjustment-submit'));
    await waitFor(() => expect(api.requestAdjustment).toHaveBeenCalledTimes(1));
    expect(api.requestAdjustment.mock.calls[0][0]).toMatchObject({ occurrenceId: ID2, slotId: ID1, workerId: ID3, country: 'AR', onDate: '2026-11-25' });
  });
  it('🔴 dia sem turno: "Sin turnos ese día", o turno fica desabilitado e Lanzar não habilita', async () => {
    api.getWorkerShifts.mockResolvedValue([]);
    await abrir();
    await escolherPrestadoraDiaTurno();
    expect(await screen.findByTestId('adjustment-no-shifts')).toHaveTextContent('Sin turnos ese día');
    expect(screen.getByTestId('adjustment-shift')).toBeDisabled();
    fireEvent.change(screen.getByTestId('adjustment-from'), { target: { value: '2026-11-25T08:00' } });
    fireEvent.change(screen.getByTestId('adjustment-to'), { target: { value: '2026-11-25T12:00' } });
    expect(screen.getByTestId('adjustment-submit')).toBeDisabled();
    expect(api.requestAdjustment).not.toHaveBeenCalled();
  });
  it('trocar o dia depois de escolher o turno descarta o turno (não manda o id de outro dia)', async () => {
    await abrir();
    await preencher();
    expect(screen.getByTestId('adjustment-submit')).toBeEnabled();
    fireEvent.change(screen.getByTestId('adjustment-date'), { target: { value: '2026-11-26' } });
    await waitFor(() => expect(api.getWorkerShifts).toHaveBeenLastCalledWith({ workerId: ID3, date: '2026-11-26', country: 'AR' }));
    await waitFor(() => expect(screen.getByTestId('adjustment-submit')).toBeDisabled());
    expect(screen.getByTestId('adjustment-hint')).toHaveTextContent('Elegí el turno.');
  });
  it('recusa de regra do servidor aparece com texto humano e o diálogo continua aberto', async () => {
    api.requestAdjustment.mockRejectedValue(new ApiError({ success: false, error: 'x', code: 'ADJUSTMENT_OVERLAP' }, 422));
    await abrir();
    await preencher();
    fireEvent.click(screen.getByTestId('adjustment-submit'));
    expect(await screen.findByTestId('adjustment-error')).toHaveTextContent('El ajuste se superpone con otro del mismo turno.');
    expect(screen.getByTestId('adjustment-dialog')).toBeInTheDocument();
  });
});

const fila = (over: Partial<PresenceReviewItem> = {}): PresenceReviewItem => ({
  kind: 'EXCEPTION_PENDING', id: 'ev-1', occurrenceId: ID2, workerId: ID3, slotId: ID1, occurredAt: '2026-11-25T14:00:00.000Z', onDate: '2026-11-25', startTime: '08:00',
  endTime: '16:00', workerName: 'Fulana Prueba', caseNumber: 1234, reason: 'GPS_INDOOR', exceptionKind: 'GEO_DECLARED', distanceM: 180, accuracyM: 35, ...over,
});
const FILA: PresenceReviewItem[] = [
  fila(),
  fila({ kind: 'CLOCK_UNVERIFIED', id: 'ev-2', reason: 'CLOCK_SUSPECT', exceptionKind: null, startTime: '22:00', endTime: '06:00' }),
  fila({ kind: 'ENTRY_REFUSED_NO_ENTRY', id: 'occ-9', slotId: null, onDate: null, startTime: null, endTime: null, reason: 'OUT_OF_WINDOW', exceptionKind: null }),
];

describe('ajuste nasce da linha (spec 126 F10)', () => {
  beforeEach(() => {
    postura([REVIEW, REQUEST]);
    api.getQueue.mockResolvedValue({ country: 'AR', countries: ['AR'], items: FILA, nextCursor: null });
  });

  it('🔴 Ajuste nas linhas com turno (lugar e hora); sem turno = texto "Sin turno", sem botão; aba mostra a contagem da fila', async () => {
    render(<PresenceReviewPage />);
    const rows = await screen.findAllByTestId('presence-row');
    expect(within(rows[0]).getByTestId('presence-adjust')).toHaveTextContent('Ajuste');
    expect(within(rows[1]).getByTestId('presence-adjust')).toBeInTheDocument();
    expect(within(rows[2]).queryByTestId('presence-adjust')).toBeNull();
    expect(within(rows[2]).getByTestId('presence-no-slot')).toHaveTextContent('Sin turno: no admite ajuste');
    expect(screen.getByTestId('adjustment-open')).toHaveTextContent('Ajuste sin fila');
  });

  it('🔴 o diálogo da linha leva os ids DO ITEM (nunca pede identificador), mostra turno/prestador/caso só leitura e pede só Desde/Hasta/Motivo/Nota', async () => {
    api.requestAdjustment.mockResolvedValue({ adjustmentId: ID1, state: 'PENDING' });
    render(<PresenceReviewPage />);
    fireEvent.click(within((await screen.findAllByTestId('presence-row'))[0]).getByTestId('presence-adjust'));
    const dlg = await screen.findByTestId('adjustment-dialog');
    for (const tid of ['adjustment-occurrence', 'adjustment-slot', 'adjustment-worker', 'adjustment-date', 'adjustment-country']) expect(within(dlg).queryByTestId(tid)).toBeNull();
    const ctx = within(dlg).getByTestId('adjustment-row-context');
    expect(ctx).toHaveTextContent('Turno 25/11/2026 · 08:00–16:00');
    expect(ctx).toHaveTextContent('Prestador/a Fulana Prueba');
    expect(ctx.querySelectorAll('input, textarea, button')).toHaveLength(0);
    expect(within(dlg).getByTestId('adjustment-pending-notice')).toHaveTextContent('Queda pendiente: otra persona de coordinación lo aprueba.');
    expect(within(dlg).getByTestId('adjustment-from')).toHaveValue('08:00');
    expect(within(dlg).getByTestId('adjustment-note-counter')).toHaveTextContent('0/280');
    expect(within(dlg).getByTestId('adjustment-health-warning')).toBeInTheDocument();
    fireEvent.change(within(dlg).getByTestId('adjustment-to'), { target: { value: '12:00' } });
    fireEvent.click(within(dlg).getByTestId('adjustment-submit'));
    await waitFor(() => expect(api.requestAdjustment).toHaveBeenCalledTimes(1));
    const body = api.requestAdjustment.mock.calls[0][0] as Record<string, unknown>;
    expect(body).toMatchObject({ occurrenceId: ID2, slotId: ID1, workerId: ID3, onDate: '2026-11-25', country: 'AR', reason: 'FORGOT_CHECK_IN', note: null });
    expect(new Date(body.adjustedTo as string).getTime() - new Date(body.adjustedFrom as string).getTime()).toBe(4 * 3_600_000);
    expect(await screen.findByTestId('adjustment-launched')).toBeInTheDocument();
  });

  it('turno que vira a meia-noite (22:00–06:00) manda 8 h; nota opcional em qualquer motivo vai aparada', async () => {
    api.requestAdjustment.mockResolvedValue({ adjustmentId: ID1, state: 'PENDING' });
    render(<PresenceReviewPage />);
    fireEvent.click(within((await screen.findAllByTestId('presence-row'))[1]).getByTestId('presence-adjust'));
    await userEvent.type(await screen.findByTestId('adjustment-note'), '  sin batería ');
    fireEvent.click(screen.getByTestId('adjustment-submit'));
    await waitFor(() => expect(api.requestAdjustment).toHaveBeenCalledTimes(1));
    const body = api.requestAdjustment.mock.calls[0][0] as Record<string, unknown>;
    expect(new Date(body.adjustedTo as string).getTime() - new Date(body.adjustedFrom as string).getTime()).toBe(8 * 3_600_000);
    expect(body).toMatchObject({ note: 'sin batería', occurrenceId: ID2 });
  });

  it('com `presence_time:decide`, o diálogo da linha resume o espelho da ocorrência do item', async () => {
    postura([REVIEW, REQUEST, DECIDE]);
    api.getTimeMirror.mockResolvedValue(MIRROR);
    render(<PresenceReviewPage />);
    fireEvent.click(within((await screen.findAllByTestId('presence-row'))[0]).getByTestId('presence-adjust'));
    expect(await screen.findByTestId('adjustment-row-mirror')).toHaveTextContent('Espejo · Medido');
    expect(api.getTimeMirror).toHaveBeenCalledWith(ID2);
  });
});

describe('ajustes por aprobar — tabela (spec 126 F10)', () => {
  beforeEach(() => postura([REVIEW, DECIDE]));

  it('🔴 "Lanzó": "Vos" trava aprovar/recusar com o aviso; nome de quem lançou quando há, senão "Otra persona"; aba com a contagem', async () => {
    api.getPendingAdjustments.mockResolvedValue({
      country: 'AR', countries: ['AR'],
      items: [pend({ adjustmentId: ID1, requestedByUid: ME }), pend({ adjustmentId: ID2, requestedByName: 'Mengano Ejemplo' }), pend({ adjustmentId: ID3 })],
    });
    await abrirAbaAjustes();
    const rows = await screen.findAllByTestId('adjustment-row');
    expect(screen.getByTestId('presence-tab-adjustments')).toHaveTextContent('Ajustes por aprobar (3)');
    expect(within(rows[0]).getByTestId('adjustment-launched-by')).toHaveTextContent('Vos');
    expect(within(rows[0]).getByTestId('adjustment-approve')).toBeDisabled();
    expect(within(rows[0]).getByTestId('adjustment-own-notice')).toHaveTextContent('Lo lanzaste vos: otra persona aprueba');
    expect(within(rows[1]).getByTestId('adjustment-launched-by')).toHaveTextContent('Mengano Ejemplo');
    expect(within(rows[2]).getByTestId('adjustment-launched-by')).toHaveTextContent('Otra persona');
    expect(rows[1]).toHaveTextContent('Fulana Prueba');
    expect(rows[1]).toHaveTextContent('25/11/2026 · 08:00–16:00');
  });
});

