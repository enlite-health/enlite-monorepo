/* eslint-disable react-refresh/only-export-components -- test helper, never hot reloaded */
/** Shared by the chat screen tests. Real session and real text; the only double is the `ChatGateway` at the edge. */
import { StrictMode } from 'react';
import { render, screen } from '@testing-library/react';
import i18next from 'i18next';
import { initReactI18next, I18nextProvider } from 'react-i18next';
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom';
import { vi, type Mock } from 'vitest';
import esJson from '@infrastructure/i18n/locales/es.json';
import ptJson from '@infrastructure/i18n/locales/pt-BR.json';
import { ChatSession } from '@application/use-cases/chat/ChatSession';
import type { ChatEvent, ChatGateway } from '@domain/repositories/ChatGateway';
import type { ChatConversation, ChatMessage } from '@domain/entities/Chat';
import type { AuthzContract } from '@domain/entities/Authz';
import { useAdminAuthStore } from '@presentation/stores/adminAuthStore';
import { ChatPage } from '../ChatPage';

export class FakeGateway implements ChatGateway {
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
  open = vi.fn(async (_id: string) => undefined);
  peek = vi.fn(async (_id: string): Promise<ChatMessage | null> => null);
  loadOlder = vi.fn(async (_id: string) => ({ hasMore: false }));
  send = vi.fn(async (_id: string, _clientId: string, _text: string) => ({ seq: 1 }));
  markRead = vi.fn((_id: string, _seq: number) => undefined);
  notifyTyping = vi.fn((_id: string) => undefined);
}

export const conversation = (id: string, over: Partial<ChatConversation> = {}): ChatConversation => ({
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
export const gateways: FakeGateway[] = [];

export function withList(items: ChatConversation[]) {
  return async (g: FakeGateway) => {
    g.emit({ type: 'conversations', items });
    g.emit({ type: 'connection', online: true });
  };
}

export function serveWith(create: Mock, onStart: (g: FakeGateway) => Promise<void>) {
  create.mockImplementation(async () => {
    const gateway = new FakeGateway(onStart);
    gateways.push(gateway);
    const labels = {
      read: async (refs: string[]) =>
        refs.map((ref) => ({ ref, caseNumber: NUMBERS[ref] ?? null, patientName: null, patientNameRedacted: false })),
    };
    const participants = { read: async () => ({ patientId: null, participants: [] }) };
    let sent = 0;
    return new ChatSession(gateway, labels, participants, () => `client-${++sent}`, () => new Date());
  });
}

export let navigate: ReturnType<typeof useNavigate>;
export let search = '';
function Probe() {
  navigate = useNavigate();
  search = useLocation().search;
  return null;
}

export const renderPage = (url = '/admin/chat', strict = false) => {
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

export const rows = () => screen.queryAllByTestId('chat-conversation');
export const ids = () => rows().map((r) => r.getAttribute('data-conversation-id'));

export async function initI18n() {
  await i18next.use(initReactI18next).init({
    lng: 'es',
    resources: { es: { translation: esJson }, 'pt-BR': { translation: ptJson } },
    interpolation: { escapeValue: false },
  });
}

/** Before each case: `es`, and a session with the chat cell. */
export async function resetChat(create: Mock) {
  gateways.length = 0;
  create.mockReset();
  await i18next.changeLanguage('es');
  useAdminAuthStore.setState({
    authz: { enforcement: 'on', permissions: ['patient_chat:join'] } as unknown as AuthzContract,
    authzStatus: 'ready',
  });
}
