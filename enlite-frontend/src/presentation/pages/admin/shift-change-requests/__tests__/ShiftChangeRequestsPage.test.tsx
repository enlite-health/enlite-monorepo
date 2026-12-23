/** ShiftChangeRequestsPage (spec 133, B2/P1). Real `es` text, and a fake at the HTTP edge: the service, the hook and the page are the real ones. */
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import i18next from 'i18next';
import esJson from '@infrastructure/i18n/locales/es.json';
import ptJson from '@infrastructure/i18n/locales/pt-BR.json';
import { chooseCombo, selectCombo } from '@presentation/components/atoms/Combobox/testUtils';
import { useAdminAuthStore } from '@presentation/stores/adminAuthStore';
import type { AuthzContract } from '@domain/entities/Authz';
import type { ShiftChangeQueueItem, ShiftChangeQueuePage } from '@infrastructure/http/AdminShiftChangeRequestsApiService';
import { AdminTherapeuticProjectsApiService } from '@infrastructure/http/AdminTherapeuticProjectsApiService';
import { expectNoRawEnumLeaks } from '../../../../../test/rawEnumLeakGuard';
import { ShiftChangeRequestsPage } from '../ShiftChangeRequestsPage';

const h = vi.hoisted(() => ({ t: (k: string): string => k }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (k: string, o?: Record<string, unknown>) => (h.t as (k: string, o?: unknown) => string)(k, o), i18n: { language: 'es' } }) }));
vi.mock('@infrastructure/services/FirebaseAuthService', () => ({
  FirebaseAuthService: vi.fn().mockImplementation(() => ({ getIdToken: vi.fn().mockResolvedValue('t') })),
}));
vi.mock('@infrastructure/http/AdminTherapeuticProjectsApiService', () => ({
  AdminTherapeuticProjectsApiService: { listServiceExitReasonOptions: vi.fn().mockResolvedValue([{ code: 'HEALTH', label: 'Salud' }, { code: 'OTHER', label: 'Otro' }]) },
}));

const item = (over: Partial<ShiftChangeQueueItem> = {}): ShiftChangeQueueItem => ({
  id: 'req-1', workerId: 'w-1', workerName: 'Fulana Prueba', caseNumber: 1234, patientId: 'p-1', serviceId: 's-1', onDate: '2026-12-28', startTime: '08:00', endTime: '12:00',
  kind: 'CANCEL', receivedAt: '2026-12-23T14:00:00.000Z', status: 'OPEN', lapsedCause: null, decidedAt: null, ...over,
});
const page = (items: ShiftChangeQueueItem[], over: Partial<ShiftChangeQueuePage> = {}): ShiftChangeQueuePage => ({ country: 'AR', countries: ['AR'], items, nextCursor: null, ...over });

type Reply = { status: number; body: unknown };
const ok = (data: unknown): Reply => ({ status: 200, body: { success: true, data } });
const refusal = (status: number, code: string): Reply => ({ status, body: { success: false, code } });
const BASE = '/api/admin/shift-change-requests';
let calls: Array<{ method: string; path: string; body: unknown }>;
let gets: Reply[];
let posts: Reply[];
/** The last GET reply repeats, so a test only lists what changes. */
const reads = (): string[] => calls.filter((c) => c.method === 'GET').map((c) => c.path.replace(BASE, ''));
const answers = (): unknown[] => calls.filter((c) => c.method === 'POST').map(({ path, body }) => [path.replace(BASE, ''), body]);

function access(cells: string[], enforcement: 'on' | 'off' = 'on'): void {
  useAdminAuthStore.setState({
    authzStatus: 'ready',
    authz: { uid: 'u', tenantId: 't', status: 'ACTIVE', permissions: cells, countries: ['AR'], groups: [], features: {}, enforcement } as AuthzContract,
  });
}

let translate: Record<'es' | 'pt-BR', typeof h.t>;
beforeAll(async () => {
  const i18n = i18next.createInstance();
  await i18n.init({ lng: 'es', resources: { es: { translation: esJson }, 'pt-BR': { translation: ptJson } }, interpolation: { escapeValue: false } });
  translate = { es: i18n.getFixedT('es') as never, 'pt-BR': i18n.getFixedT('pt-BR') as never };
});
beforeEach(() => {
  h.t = translate.es;
  [calls, gets, posts] = [[], [], []];
  access(['patient_itinerary:update']);
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    const { pathname, search } = new URL(url);
    calls.push({ method: init.method as string, path: pathname + search, body: init.body === undefined ? undefined : JSON.parse(init.body as string) });
    const queue = init.method === 'GET' ? gets : posts;
    const reply = queue.length > 1 ? queue.shift() : queue[0];
    if (!reply) throw new TypeError('network down');
    return new Response(JSON.stringify(reply.body), { status: reply.status });
  }));
});
afterEach(() => { vi.unstubAllGlobals(); });

async function openRelease(): Promise<HTMLElement> {
  await userEvent.click(await screen.findByRole('button', { name: 'Sacarla del turno' }));
  return screen.getByRole('dialog', { name: 'Sacarla del turno' });
}
async function confirmRelease(): Promise<void> {
  const dialog = await openRelease();
  await selectCombo(within(dialog).getByTestId('shift-change-reason'), 'Salud');
  await userEvent.click(screen.getByTestId('shift-change-release-confirm'));
}

describe('ShiftChangeRequestsPage: access', () => {
  it('without the cell says "Sin acceso" and never calls the API', () => {
    access(['worker:read']);
    render(<ShiftChangeRequestsPage />);
    expect(screen.getByTestId('shift-change-no-access')).toHaveTextContent('Sin acceso');
    expect(calls).toEqual([]);
  });

  it('403 of the API with the front engine off gives the same screen', async () => {
    access([], 'off');
    gets = [refusal(403, 'missing_cell')];
    render(<ShiftChangeRequestsPage />);
    expect(await screen.findByTestId('shift-change-no-access')).toHaveTextContent('Sin acceso');
  });

  it('while the access is loading, or failed, it says so without calling the API', () => {
    useAdminAuthStore.setState({ authz: null, authzStatus: 'loading' });
    const { unmount } = render(<ShiftChangeRequestsPage />);
    expect(screen.getByText('Cargando…')).toBeInTheDocument();
    unmount();
    useAdminAuthStore.setState({ authz: null, authzStatus: 'error' });
    render(<ShiftChangeRequestsPage />);
    expect(screen.getByRole('alert')).toHaveTextContent('No se pudo verificar tu acceso');
    expect(calls).toEqual([]);
  });
});

describe('ShiftChangeRequestsPage: the queue', () => {
  it('shows exactly the six columns, the reason in words, and both answers on every request', async () => {
    gets = [ok(page([item(), item({ id: 'req-2', kind: 'TIME' }), item({ id: 'req-3', kind: 'OTHER', workerName: null, caseNumber: null })]))];
    const { container } = render(<ShiftChangeRequestsPage />);
    const rows = await screen.findAllByTestId('shift-change-row');
    expect(screen.getAllByRole('columnheader').map((c) => c.textContent)).toEqual(['Prestador/a', 'Caso', 'Turno', 'Motivo', 'Recibido el', 'Acciones']);
    const cells = (row: HTMLElement): Array<string | null> => within(row).getAllByRole('cell').map((c) => c.textContent);
    expect(cells(rows[0]).slice(0, 4)).toEqual(['Fulana Prueba', 'Caso EN1234', '28/12/2026 · 08:00–12:00', 'Cancelar el turno']);
    expect(cells(rows[0])[4]).toMatch(/^23\/12\/2026/);
    expect(cells(rows[1])[3]).toBe('Cambiar el horario');
    expect(cells(rows[2]).slice(0, 4)).toEqual(['—', '—', '28/12/2026 · 08:00–12:00', 'Otro motivo']);
    for (const row of rows) expect(within(row).getAllByRole('button').map((b) => b.textContent)).toEqual(['Mantener el turno', 'Sacarla del turno']);
    expect(reads()).toEqual(['?filter=open']);
    expectNoRawEnumLeaks(container);
  });

  it('the filters re-read the queue; what can no longer be answered shows its situation instead of the buttons', async () => {
    gets = [
      ok(page([item()])),
      ok(page([item({ status: 'LAPSED', lapsedCause: 'SHIFT_STARTED' }), item({ id: 'req-2', status: 'LAPSED', lapsedCause: 'SHIFT_NO_LONGER_HERS' })])),
      ok(page([item({ status: 'RELEASED', decidedAt: '2026-12-24T14:00:00.000Z' }), item({ id: 'req-2', status: 'DECLINED', decidedAt: '2026-12-24T14:00:00.000Z' })])),
    ];
    render(<ShiftChangeRequestsPage />);
    await screen.findByRole('button', { name: 'Mantener el turno' });
    expect(screen.getByRole('button', { name: 'Pendientes' })).toHaveAttribute('aria-pressed', 'true');

    await userEvent.click(screen.getByRole('button', { name: 'Sin respuesta' }));
    expect(await screen.findByText('El turno ya empezó')).toBeInTheDocument();
    expect(screen.getByText('Ya no tiene ese turno')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Mantener el turno' })).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Respondidos' }));
    expect(await screen.findByText(/^Salió del turno/)).toBeInTheDocument();
    expect(screen.getByText(/^Mantiene el turno/)).toBeInTheDocument();
    expect(screen.getAllByText(/^24\/12\/2026/)).toHaveLength(2);
    expect(reads()).toEqual(['?filter=open', '?filter=lapsed', '?filter=decided']);
  });

  it('the country filter exists only with more than one country, and re-reads', async () => {
    gets = [ok(page([item()], { countries: ['AR', 'BR'] }))];
    render(<ShiftChangeRequestsPage />);
    await screen.findByTestId('shift-change-row');
    chooseCombo(screen.getByTestId('shift-change-filter-country'), 'BR');
    await waitFor(() => expect(reads()).toEqual(['?filter=open', '?filter=open&country=BR']));
  });

  it('a read error shows the error, never the empty queue', async () => {
    gets = [{ status: 500, body: { success: false } }];
    render(<ShiftChangeRequestsPage />);
    expect(await screen.findByTestId('shift-change-load-error')).toHaveTextContent('No se pudieron cargar los pedidos');
    expect(screen.queryByText('No hay pedidos')).not.toBeInTheDocument();
  });

  it('an empty page with a cursor offers "Cargar más" and does not say it is empty; the end says so', async () => {
    gets = [ok(page([], { nextCursor: '2026-12-24_a' })), ok(page([item()], { nextCursor: '2026-12-28_b' })), ok(page([]))];
    render(<ShiftChangeRequestsPage />);
    const more = await screen.findByRole('button', { name: 'Cargar más' });
    expect(screen.queryByText('No hay pedidos')).not.toBeInTheDocument();
    await userEvent.click(more);
    expect(await screen.findAllByTestId('shift-change-row')).toHaveLength(1);
    await userEvent.click(screen.getByRole('button', { name: 'Cargar más' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Cargar más' })).not.toBeInTheDocument());
    expect(screen.getAllByTestId('shift-change-row')).toHaveLength(1);
    expect(reads()).toEqual(['?filter=open', '?filter=open&cursor=2026-12-24_a', '?filter=open&cursor=2026-12-28_b']);
  });

  it('nothing left to read says "No hay pedidos"', async () => {
    gets = [ok(page([]))];
    render(<ShiftChangeRequestsPage />);
    expect(await screen.findByText('No hay pedidos')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Cargar más' })).not.toBeInTheDocument();
  });

  it('when "Cargar más" fails, what was read stays, with the error and the button to retry', async () => {
    gets = [ok(page([item()], { nextCursor: 'c' })), { status: 500, body: {} }];
    render(<ShiftChangeRequestsPage />);
    await userEvent.click(await screen.findByRole('button', { name: 'Cargar más' }));
    expect(await screen.findByTestId('shift-change-load-error')).toBeInTheDocument();
    expect(screen.getAllByTestId('shift-change-row')).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Cargar más' })).toBeEnabled();
  });

  it('a late answer of the previous filter does not land on the current one', async () => {
    let late: (r: Response) => void = () => undefined;
    const body = (p: ShiftChangeQueuePage): Response => new Response(JSON.stringify({ success: true, data: p }));
    vi.stubGlobal('fetch', vi.fn((url: string) => (url.includes('filter=open') ? new Promise<Response>((r) => { late = r; }) : Promise.resolve(body(page([]))))));
    render(<ShiftChangeRequestsPage />);
    await userEvent.click(screen.getByRole('button', { name: 'Respondidos' }));
    await screen.findByText('No hay pedidos');
    late(body(page([item()])));
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByTestId('shift-change-row')).not.toBeInTheDocument();
  });
});

describe('ShiftChangeRequestsPage: "Cargar más" across filters', () => {
  it('a late next page of the previous filter does not enter the current list', async () => {
    let late: (r: Response) => void = () => undefined;
    const body = (p: ShiftChangeQueuePage): Response => new Response(JSON.stringify({ success: true, data: p }));
    vi.stubGlobal('fetch', vi.fn((url: string) => {
      if (url.includes('cursor=')) return new Promise<Response>((r) => { late = r; });
      return Promise.resolve(body(url.includes('filter=open') ? page([item()], { nextCursor: 'c' }) : page([])));
    }));
    render(<ShiftChangeRequestsPage />);
    await userEvent.click(await screen.findByRole('button', { name: 'Cargar más' }));
    await userEvent.click(screen.getByRole('button', { name: 'Respondidos' }));
    await screen.findByText('No hay pedidos');
    late(body(page([item({ id: 'req-late' })])));
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByTestId('shift-change-row')).not.toBeInTheDocument();
  });
});

describe('ShiftChangeRequestsPage: the answer', () => {
  it('"Mantener el turno" sends no field and re-reads the queue: the row leaves because the server stopped returning it', async () => {
    gets = [ok(page([item(), item({ id: 'req-2' })])), ok(page([item({ id: 'req-2' })]))];
    posts = [ok({ id: 'req-1', status: 'DECLINED' })];
    render(<ShiftChangeRequestsPage />);
    await userEvent.click((await screen.findAllByRole('button', { name: 'Mantener el turno' }))[0]);
    await waitFor(() => expect(reads()).toHaveLength(2));
    await waitFor(() => expect(screen.getAllByTestId('shift-change-row')).toHaveLength(1));
    expect(answers()).toEqual([['/req-1/decline', undefined]]);
  });

  it('the row is never removed from memory: while the server still returns it, it stays', async () => {
    gets = [ok(page([item()]))];
    posts = [ok({ id: 'req-1', status: 'DECLINED' })];
    render(<ShiftChangeRequestsPage />);
    await userEvent.click(await screen.findByRole('button', { name: 'Mantener el turno' }));
    await waitFor(() => expect(reads()).toHaveLength(2));
    expect(await screen.findByTestId('shift-change-row')).toBeInTheDocument();
  });

  it('"Sacarla del turno" requires a reason of the catalog, says the day is left uncovered, and sends no substitute', async () => {
    gets = [ok(page([item()])), ok(page([]))];
    posts = [ok({ id: 'req-1', status: 'RELEASED' })];
    render(<ShiftChangeRequestsPage />);
    const dialog = await openRelease();
    expect(dialog).toHaveTextContent('El turno del 28/12/2026 queda sin cubrir');
    expect(dialog).not.toHaveTextContent('Esto no cambia el horario');
    expect(screen.getByTestId('shift-change-release-confirm')).toBeDisabled();
    await selectCombo('Motivo de la salida', 'Salud');
    await userEvent.click(screen.getByTestId('shift-change-release-confirm'));
    expect(await screen.findByText('No hay pedidos')).toBeInTheDocument();
    expect(answers()).toEqual([['/req-1/release', { reasonCode: 'HEALTH', substituteWorkerId: null }]]);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByTestId('shift-change-notice')).not.toBeInTheDocument();
  });

  it('for "Cambiar el horario" the dialog says that the time does not change', async () => {
    gets = [ok(page([item({ kind: 'TIME' })]))];
    render(<ShiftChangeRequestsPage />);
    expect(await openRelease()).toHaveTextContent('Esto no cambia el horario: la saca de este turno.');
  });

  it('when the catalog of reasons does not load, it says so and cannot be confirmed', async () => {
    vi.mocked(AdminTherapeuticProjectsApiService.listServiceExitReasonOptions).mockRejectedValueOnce(new Error('down'));
    gets = [ok(page([item()]))];
    render(<ShiftChangeRequestsPage />);
    await openRelease();
    expect(await screen.findByTestId('shift-change-reason-error')).toHaveTextContent('No se pudieron cargar los motivos');
    expect(screen.getByTestId('shift-change-release-confirm')).toBeDisabled();
  });

  it('cancelling, by the button or by Escape, writes nothing', async () => {
    gets = [ok(page([item()]))];
    render(<ShiftChangeRequestsPage />);
    await openRelease();
    await userEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await openRelease();
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(answers()).toEqual([]);
  });

  it('a check-in already registered is refused inside the dialog, with its own text', async () => {
    gets = [ok(page([item()]))];
    posts = [refusal(409, 'CHECK_IN_ALREADY_REGISTERED')];
    render(<ShiftChangeRequestsPage />);
    await confirmRelease();
    expect(await screen.findByTestId('shift-change-dialog-error')).toHaveTextContent('Ya hay una entrada registrada en ese turno de hoy. No se la puede sacar.');
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('attendance out of reach: she is off the shift, and the screen says it could not be checked', async () => {
    gets = [ok(page([item()])), ok(page([]))];
    posts = [ok({ id: 'req-1', status: 'RELEASED', presenceUnverified: true })];
    render(<ShiftChangeRequestsPage />);
    await confirmRelease();
    expect(await screen.findByRole('status')).toHaveTextContent(
      'La sacamos del turno, pero no pudimos verificar si ya había una entrada registrada hoy. Revisalo en el control de asistencia.',
    );
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it.each([
    [409, 'shift_change_request_lapsed', 'Ese pedido ya no se puede responder'],
    [409, 'shift_change_already_decided', 'Ese pedido ya tiene una respuesta'],
    [404, 'NOT_FOUND', 'No encontramos ese pedido'],
  ])('%i %s: closes the dialog, says why and re-reads the queue', async (status, code, text) => {
    gets = [ok(page([item()])), ok(page([]))];
    posts = [refusal(status, code)];
    render(<ShiftChangeRequestsPage />);
    await confirmRelease();
    expect(await screen.findByTestId('shift-change-notice')).toHaveTextContent(text);
    expect(await screen.findByText('No hay pedidos')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(reads()).toHaveLength(2);
  });

  it('any other failure says it was not saved, never the code: on the page for decline, in the dialog for release', async () => {
    gets = [ok(page([item()]))];
    posts = [refusal(409, 'ITINERARY_OVERLAP')];
    render(<ShiftChangeRequestsPage />);
    await userEvent.click(await screen.findByRole('button', { name: 'Mantener el turno' }));
    expect(await screen.findByTestId('shift-change-notice')).toHaveTextContent(/^No se pudo guardar la respuesta\. Probá de nuevo\.$/);
    await confirmRelease();
    expect(await screen.findByTestId('shift-change-dialog-error')).toHaveTextContent('No se pudo guardar la respuesta');
  });
});

it('pt-BR has every text of the screen', async () => {
  h.t = translate['pt-BR'];
  gets = [ok(page([item({ kind: 'TIME' })]))];
  const { container } = render(<ShiftChangeRequestsPage />);
  await userEvent.click(await screen.findByRole('button', { name: 'Tirá-la do turno' }));
  expect(screen.getByRole('dialog')).toHaveTextContent('O turno de 28/12/2026 fica sem cobertura');
  expect(container.textContent).not.toContain('admin.shiftChangeRequests');
  const keys = (o: object, p = ''): string[] => Object.entries(o).flatMap(([k, v]) => (typeof v === 'object' ? keys(v, `${p}${k}.`) : [p + k]));
  expect(keys(ptJson.admin.shiftChangeRequests)).toEqual(keys(esJson.admin.shiftChangeRequests));
});

describe('ShiftChangeRequestsPage: Clarity mask', () => {
  // Sweeps the whole document (text and attributes), so a new field that prints any of these unmasked fails too.
  const PERSONAL = /Fulana|Prueba|1234|28\/12\/2026|08:00|12:00/;

  function sweep(): { found: string[]; unmasked: string[] } {
    const found: string[] = [];
    const unmasked: string[] = [];
    const check = (value: string, el: Element, where: string): void => {
      if (!PERSONAL.test(value)) return;
      found.push(value);
      if (!el.closest('[data-clarity-mask="True"]')) unmasked.push(`${where}: ${value}`);
    };
    for (const el of Array.from(document.body.querySelectorAll('*'))) {
      for (const a of Array.from(el.attributes)) check(a.value, el, a.name);
      for (const n of Array.from(el.childNodes)) if (n.nodeType === Node.TEXT_NODE) check(n.textContent ?? '', el, 'text');
    }
    return { found, unmasked };
  }

  it('every name, case number and shift on screen, with the dialog open too, is inside a masked element', async () => {
    gets = [ok(page([item()]))];
    render(<ShiftChangeRequestsPage />);
    await screen.findByTestId('shift-change-row');
    expect(sweep().found).toEqual(['Fulana Prueba', 'Caso EN1234', '28/12/2026 · 08:00–12:00']);
    expect(sweep().unmasked).toEqual([]);

    await openRelease();
    expect(sweep().found).toContain('El turno del 28/12/2026 queda sin cubrir');
    expect(sweep().unmasked).toEqual([]);
  });
});
