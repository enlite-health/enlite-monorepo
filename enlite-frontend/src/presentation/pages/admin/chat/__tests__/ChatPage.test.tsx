/** Chat inbox (spec 134). Real session and real `es` text; the only double is the `ChatGateway` at the edge. */
import { StrictMode } from 'react';
import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import i18next from 'i18next';
import { I18nextProvider, initReactI18next } from 'react-i18next';
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom';
import esJson from '@infrastructure/i18n/locales/es.json';
import ptJson from '@infrastructure/i18n/locales/pt-BR.json';
import { ChatSession } from '@application/use-cases/chat/ChatSession';
import { ChatRefusedError, type ChatEvent, type ChatGateway } from '@domain/repositories/ChatGateway';
import type { ChatConversation } from '@domain/entities/Chat';
import type { AuthzContract } from '@domain/entities/Authz';
import { useAdminAuthStore } from '@presentation/stores/adminAuthStore';
import { ChatPage } from '../ChatPage';

const h = vi.hoisted(() => ({ create: vi.fn() }));
vi.mock('@infrastructure/chat/chatFactory', () => ({ createChatSession: h.create }));

class FakeGateway implements ChatGateway {
  emit: (event: ChatEvent) => void = () => undefined;
  started = 0;
  stopped = 0;
  constructor(private readonly onStart: (g: FakeGateway) => Promise<void>) {}
  start = () => {
    this.started += 1;
    return this.onStart(this);
  };
  stop = () => {
    this.stopped += 1;
  };
  subscribe = (listener: (event: ChatEvent) => void) => {
    this.emit = listener;
    return () => undefined;
  };
  open = async () => undefined;
  loadOlder = async () => ({ hasMore: false });
  send = async () => ({ seq: 1 });
  markRead = () => undefined;
  notifyTyping = () => undefined;
}

const conversation = (id: string, over: Partial<ChatConversation> = {}): ChatConversation => ({
  id,
  kind: 'case_providers',
  state: 'open',
  canWrite: true,
  externalRef: `ref-${id}`,
  ready: true,
  participants: [],
  lastActivityAt: '2026-12-01T12:00:00.000Z',
  lastSeq: 0,
  readSeq: 0,
  myAccount: 'me',
  ...over,
});

const NUMBERS: Record<string, number> = { 'ref-a': 1001, 'ref-b': 1002, 'ref-c': 1003, 'ref-fam': 1009 };
let gateways: FakeGateway[] = [];

function withList(items: ChatConversation[]) {
  return async (g: FakeGateway) => {
    g.emit({ type: 'conversations', items });
    g.emit({ type: 'connection', online: true });
  };
}

function serve(onStart: (g: FakeGateway) => Promise<void>) {
  h.create.mockImplementation(async () => {
    const gateway = new FakeGateway(onStart);
    gateways.push(gateway);
    const labels = { read: async (refs: string[]) => refs.map((ref) => ({ ref, caseNumber: NUMBERS[ref] ?? null })) };
    return new ChatSession(gateway, labels, () => 'id', () => new Date());
  });
}

let navigate: ReturnType<typeof useNavigate>;
let search = '';
function Probe() {
  navigate = useNavigate();
  search = useLocation().search;
  return null;
}

const renderPage = (url = '/admin/chat', strict = false) => {
  const tree = (
    <I18nextProvider i18n={i18next}>
      <MemoryRouter initialEntries={[url]}>
        <ChatPage />
        <Probe />
      </MemoryRouter>
    </I18nextProvider>
  );
  return render(strict ? <StrictMode>{tree}</StrictMode> : tree);
};

const rows = () => screen.queryAllByTestId('chat-conversation');
const ids = () => rows().map((r) => r.getAttribute('data-conversation-id'));

beforeAll(async () => {
  await i18next.use(initReactI18next).init({
    lng: 'es',
    resources: { es: { translation: esJson }, 'pt-BR': { translation: ptJson } },
    interpolation: { escapeValue: false },
  });
});

beforeEach(async () => {
  gateways = [];
  h.create.mockReset();
  await i18next.changeLanguage('es');
  useAdminAuthStore.setState({
    authz: { enforcement: 'on', permissions: ['patient_chat:join'] } as unknown as AuthzContract,
    authzStatus: 'ready',
  });
});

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
    expect(await screen.findByText('Caso EN1001')).toBeTruthy();
    expect(gateways[0].stopped).toBe(1);
  });

  it('list, then offline keeps it on screen', async () => {
    serve(withList([conversation('a'), conversation('z', { externalRef: 'ref-none' })]));
    renderPage();
    expect(await screen.findByText('Caso EN1001')).toBeTruthy();
    expect(screen.getByText('Caso sin número')).toBeTruthy();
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
  it('orders by last activity, leaves other kinds out and has one pressed filter', async () => {
    serve(
      withList([
        conversation('a', { lastActivityAt: '2026-12-01T10:00:00.000Z' }),
        conversation('b', { lastActivityAt: null }),
        conversation('c', { lastActivityAt: '2026-12-02T10:00:00.000Z' }),
        conversation('fam', { kind: 'case_family' }),
      ]),
    );
    renderPage();
    await screen.findByText('Caso EN1003');
    expect(ids()).toEqual(['c', 'a', 'b']);
    const filters = within(screen.getByRole('group', { name: 'Tipo de grupo' })).getAllByRole('button');
    expect(filters.map((f) => f.getAttribute('aria-pressed'))).toEqual(['true']);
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
    await screen.findByText('Caso EN1001');
    expect(screen.getByText('Elegí una conversación')).toBeTruthy();
    await userEvent.click(rows()[0]);
    await userEvent.click(rows()[1]);
    expect(search).toBe('?c=b');
    act(() => navigate(-1));
    expect(search).toBe('?c=a');
    expect(rows().map((r) => r.getAttribute('aria-current'))).toEqual(['true', null]);
    expect(gateways).toHaveLength(1);
  });

  it('StrictMode leaves one live session, and unmount closes it', async () => {
    serve(withList([conversation('a')]));
    const view = renderPage('/admin/chat', true);
    await screen.findByText('Caso EN1001');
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
