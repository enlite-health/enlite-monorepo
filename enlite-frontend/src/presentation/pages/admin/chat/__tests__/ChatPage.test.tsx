/** Chat inbox (spec 134). Real session and real `es` text; the only double is the `ChatGateway` at the edge. */
import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import { act, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import i18next from 'i18next';
import esJson from '@infrastructure/i18n/locales/es.json';
import ptJson from '@infrastructure/i18n/locales/pt-BR.json';
import { ChatRefusedError } from '@domain/repositories/ChatGateway';
import type { AuthzContract } from '@domain/entities/Authz';
import { useAdminAuthStore } from '@presentation/stores/adminAuthStore';
import { conversation, withList, serveWith, gateways, renderPage, rows, ids, navigate, search, initI18n, resetChat } from './chatHarness';

const h = vi.hoisted(() => ({ create: vi.fn() }));
vi.mock('@infrastructure/chat/chatFactory', () => ({ createChatSession: h.create }));

const serve = (onStart: Parameters<typeof serveWith>[1]) => serveWith(h.create, onStart);

beforeAll(initI18n);
beforeEach(() => resetChat(h.create));

describe('ChatPage: states', () => {
  it('loading before the first list', () => {
    serve(() => new Promise(() => undefined));
    renderPage();
    expect(screen.getByText('Cargando conversaciones…')).toBeTruthy();
  });

  it('empty', async () => {
    serve(withList([]));
    renderPage();
    expect(await screen.findByText('Sin conversaciones')).toBeTruthy();
    expect(screen.getByText('Cuando tengas una, la vas a ver acá.')).toBeTruthy();
    expect(screen.getByText('Elegí una conversación')).toBeTruthy();
  });

  it('error, and retry starts a new session', async () => {
    serve(async () => Promise.reject(new Error('down')));
    renderPage();
    expect(await screen.findByText('No pudimos cargar')).toBeTruthy();
    serve(withList([conversation('a')]));
    await userEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    expect(await screen.findByText('Equipo · Caso EN1001')).toBeTruthy();
    expect(gateways[0].stopped).toBe(1);
  });

  it('list, then offline keeps it on screen', async () => {
    serve(withList([conversation('a'), conversation('z', { externalRef: 'ref-none' })]));
    renderPage();
    expect(await screen.findByText('Equipo · Caso EN1001')).toBeTruthy();
    expect(screen.getByText('Equipo · Caso sin número')).toBeTruthy();
    expect(screen.queryByRole('status')).toBeNull();
    act(() => gateways[0].emit({ type: 'connection', online: false }));
    expect(screen.getByRole('status').textContent).toBe('Sin conexión. Reconectando…');
    expect(rows()).toHaveLength(2);
  });

  it('403 of the directory gives the no-access notice', async () => {
    serve(async () => Promise.reject(new ChatRefusedError('403')));
    renderPage();
    expect(await screen.findByTestId('chat-no-access')).toBeTruthy();
  });

  it('without the cell: no access and no session', () => {
    useAdminAuthStore.setState({ authz: { enforcement: 'on', permissions: [] } as unknown as AuthzContract, authzStatus: 'ready' });
    renderPage();
    expect(screen.getByTestId('chat-no-access')).toBeTruthy();
    expect(h.create).not.toHaveBeenCalled();
  });
});

describe('ChatPage: list', () => {
  it('orders by last activity, leaves other kinds out and has one pressed filter of three', async () => {
    serve(
      withList([
        conversation('a', { lastActivityAt: '2026-12-01T10:00:00.000Z' }),
        conversation('b', { lastActivityAt: null }),
        conversation('c', { lastActivityAt: '2026-12-02T10:00:00.000Z' }),
        conversation('fam', { kind: 'case_family' }),
      ]),
    );
    renderPage();
    await screen.findByText('Equipo · Caso EN1003');
    expect(ids()).toEqual(['c', 'a', 'b']);
    const filters = within(screen.getByRole('group', { name: 'Tipo de grupo' })).getAllByRole('button');
    expect(filters.map((f) => f.getAttribute('aria-pressed'))).toEqual(['true', 'false', 'false']);
  });

  it('caps at 99+, names the unread and clears them on my own read receipt', async () => {
    serve(withList([conversation('a', { lastSeq: 150 })]));
    renderPage();
    expect(await screen.findByText('99+')).toBeTruthy();
    expect(screen.getByRole('button', { name: /EN1001.*No leídas: 150/ })).toBeTruthy();
    act(() => gateways[0].emit({ type: 'receipt', conversationId: 'a', account: 'other', kind: 'read', seq: 150 }));
    expect(screen.getByText('99+')).toBeTruthy();
    act(() => gateways[0].emit({ type: 'receipt', conversationId: 'a', account: 'me', kind: 'read', seq: 150 }));
    expect(screen.queryByText('99+')).toBeNull();
  });

  it('a group without topic is disabled', async () => {
    serve(withList([conversation('a', { ready: false })]));
    renderPage();
    expect(await screen.findByText('Grupo en preparación')).toBeTruthy();
    expect((rows()[0] as HTMLButtonElement).disabled).toBe(true);
  });

  it('keeps the choice in the query; browser back returns to the previous one', async () => {
    serve(withList([conversation('a'), conversation('b')]));
    renderPage('/admin/chat?c=unknown');
    await screen.findByText('Equipo · Caso EN1001');
    expect(screen.getByText('Elegí una conversación')).toBeTruthy();
    await userEvent.click(rows()[0]);
    await userEvent.click(rows()[1]);
    expect(search).toBe('?c=b');
    act(() => navigate(-1));
    expect(search).toBe('?c=a');
    expect(rows().map((r) => r.getAttribute('aria-current'))).toEqual(['true', null]);
    expect(gateways).toHaveLength(1);
  });

  it('keeps the list filter in the query when opening a conversation and going back', async () => {
    serve(withList([conversation('a')]));
    renderPage('/admin/chat?f=teams');
    await screen.findByText('Equipo · Caso EN1001');
    await userEvent.click(rows()[0]);
    expect(search).toBe('?f=teams&c=a');
    await userEvent.click(screen.getByRole('button', { name: 'Volver' }));
    expect(search).toBe('?f=teams');
  });

  it('the breadcrumb ends in the page heading', async () => {
    serve(withList([]));
    renderPage();
    const trail = screen.getByRole('navigation', { name: 'Comunicación' });
    expect(within(trail).getByText('Comunicación')).toBeTruthy();
    expect(within(trail).getByRole('heading', { level: 1 }).textContent).toBe('Mensajería');
  });

  it('nothing selected: hint, count of unread conversations and storage notice; reading updates it', async () => {
    serve(withList([conversation('a', { lastSeq: 5 }), conversation('b', { lastSeq: 2 }), conversation('c')]));
    renderPage();
    const panel = await screen.findByTestId('chat-empty-panel');
    expect(within(panel).getByText('Elegí una conversación')).toBeTruthy();
    expect(within(panel).getByText('Acá llegan los mensajes de los equipos, desde la app EnLite.')).toBeTruthy();
    expect(within(panel).getByText('2 sin leer')).toBeTruthy();
    expect(within(panel).getByText(/La información clínica va en la historia clínica/)).toBeTruthy();
    act(() => gateways[0].emit({ type: 'receipt', conversationId: 'a', account: 'me', kind: 'read', seq: 5 }));
    expect(within(panel).getByText('1 sin leer')).toBeTruthy();
    act(() => gateways[0].emit({ type: 'receipt', conversationId: 'b', account: 'me', kind: 'read', seq: 2 }));
    expect(within(panel).queryByText(/sin leer/)).toBeNull();
  });

  it('unread filter with nothing unread: the panel only says the inbox is up to date', async () => {
    serve(withList([conversation('a')]));
    renderPage('/admin/chat?f=unread');
    const panel = await screen.findByTestId('chat-empty-panel');
    expect(panel.textContent).toBe('Elegí una conversaciónTu bandeja está al día.');
  });

  it('StrictMode leaves one live session, and unmount closes it', async () => {
    serve(withList([conversation('a')]));
    const view = renderPage('/admin/chat', true);
    await screen.findByText('Equipo · Caso EN1001');
    expect(gateways.filter((g) => g.started > g.stopped)).toHaveLength(1);
    view.unmount();
    expect(gateways.filter((g) => g.started > g.stopped)).toHaveLength(0);
  });

  it('renders in pt-BR, with the same admin.chat keys in both languages', async () => {
    await i18next.changeLanguage('pt-BR');
    serve(withList([]));
    renderPage();
    expect(await screen.findByText('Sem conversas')).toBeTruthy();
    const keys = (node: object, prefix = ''): string[] =>
      Object.entries(node).flatMap(([k, v]) => (typeof v === 'object' ? keys(v as object, `${prefix}${k}.`) : [`${prefix}${k}`]));
    expect(keys(esJson.admin.chat).length).toBeGreaterThan(0);
    expect(keys(esJson.admin.chat)).toEqual(keys(ptJson.admin.chat));
  });
});
