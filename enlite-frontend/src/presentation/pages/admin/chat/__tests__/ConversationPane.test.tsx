/** The open conversation (spec 134). Real session and real text; the only double is the `ChatGateway`. */
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { act, fireEvent, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import i18next from 'i18next';
import { ChatKeyUnavailableError, ChatOfflineError, ChatRefusedError } from '@domain/repositories/ChatGateway';
import type { ChatConversation, ChatMessage } from '@domain/entities/Chat';
import { ChatSession } from '@application/use-cases/chat/ChatSession';
import { messageAt, rosterPerson } from '../../../../../test/chatFixtures';
import { conversation, FakeGateway, gateways, initI18n, renderPage, resetChat, serveWith, withList } from './chatHarness';

const h = vi.hoisted(() => ({ create: vi.fn() }));
vi.mock('@infrastructure/chat/chatFactory', () => ({ createChatSession: h.create }));

const chat = (over: Partial<ChatConversation> = {}) =>
  conversation('a', { participants: [{ account: 'other', role: 'member' }], ...over });

// Built from local parts: the bubble shows the reader's clock, so the expected hour holds in any time zone.
const message = messageAt(new Date(2026, 11, 1, 10, 32).toISOString());

let visibility: DocumentVisibilityState = 'visible';

async function openChat(over: Partial<ChatConversation> = {}) {
  serveWith(h.create, withList([chat(over)]));
  const view = renderPage('/admin/chat?c=a');
  await screen.findByTestId('chat-conversation-pane');
  return { ...view, gateway: gateways[0] };
}

type Gateway = (typeof gateways)[number];
const receive = (g: Gateway, m: ChatMessage) => act(() => g.emit({ type: 'message', conversationId: 'a', message: m }));
const bubbles = () => screen.queryAllByTestId('chat-message');

async function write(text: string) {
  await userEvent.type(screen.getByRole('textbox'), `${text}{Enter}`);
}

beforeAll(async () => {
  await initI18n();
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility });
});

beforeEach(async () => {
  visibility = 'visible';
  await resetChat(h.create);
});

afterEach(() => {
  vi.useRealTimers();
});

describe('ConversationPane: messages', () => {
  it('a reply shows on screen exactly once, even when the engine echoes it', async () => {
    const { gateway } = await openChat();
    await write('CANARIO-134 reply');
    act(() =>
      gateway.emit({ type: 'message', conversationId: 'a', message: { ...message(1, 'me', 'CANARIO-134 reply'), clientId: 'client-1' } }),
    );
    expect(screen.getAllByText('CANARIO-134 reply')).toHaveLength(1);
    expect(gateway.send).toHaveBeenCalledTimes(1);
  });

  it('blank text is not sent', async () => {
    const { gateway } = await openChat();
    await write('   ');
    expect(gateway.send).not.toHaveBeenCalled();
    expect((screen.getByRole('button', { name: 'Enviar' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByRole('textbox').getAttribute('maxlength')).toBe('4000');
  });

  it('markup is shown as text', async () => {
    const { gateway, container } = await openChat();
    receive(gateway, message(1, 'other', '<b>x</b>'));
    expect(screen.getByText('<b>x</b>')).toBeTruthy();
    expect(container.querySelector('[role="log"] b')).toBeNull();
    expect(screen.getByRole('log').getAttribute('data-clarity-mask')).toBe('True');
  });

  it('role above the first message of a sequence, and unavailable text', async () => {
    const { gateway } = await openChat();
    receive(gateway, message(1, 'other', 'CANARIO-134 one'));
    receive(gateway, message(2, 'other', null));
    receive(gateway, message(3, 'left', 'CANARIO-134 three'));
    const log = within(screen.getByRole('log'));
    expect(log.getAllByText('Prestador')).toHaveLength(1);
    expect(log.getByText('Participante')).toBeTruthy();
    expect(log.getByText('Mensaje no disponible').className).toContain('italic');
  });

  it('delivery of my last message: sent, received, read', async () => {
    const { gateway } = await openChat();
    receive(gateway, message(1, 'me', 'CANARIO-134 first'));
    receive(gateway, message(2, 'me', 'CANARIO-134 last'));
    const [first, last] = bubbles();
    const state = (text: string) => within(last).getByText(text).className.includes('sr-only');
    expect(first.querySelector('svg')).toBeNull();
    expect(last.textContent).toContain('10:32');
    expect(last.querySelector('.lucide-check')).not.toBeNull();
    expect(state('Enviado')).toBe(true);
    const receipt = (kind: 'received' | 'read') =>
      act(() => gateway.emit({ type: 'receipt', conversationId: 'a', account: 'other', kind, seq: 2 }));
    receipt('received');
    expect(last.querySelector('.lucide-check-check')).not.toBeNull();
    expect(state('Recibido')).toBe(true);
    receipt('read');
    expect(last.querySelector('.lucide-check-check')).not.toBeNull();
    expect(state('Leído')).toBe(false);
    expect(screen.getAllByText('Leído')).toHaveLength(1);
  });

  it('a separator opens each day, and the author is named again after it', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 11, 2, 12, 0));
    const { gateway } = await openChat();
    receive(gateway, message(1, 'other', 'CANARIO-134 one'));
    receive(gateway, message(2, 'other', 'CANARIO-134 two'));
    receive(gateway, { ...message(3, 'other', 'CANARIO-134 three'), sentAt: new Date(2026, 11, 2, 10, 32).toISOString() });
    expect(screen.getAllByTestId('chat-day').map((d) => d.textContent)).toEqual(['Ayer', 'Hoy']);
    expect(within(screen.getByRole('log')).getAllByText('Prestador')).toHaveLength(2);
  });

  it('author by full name with initials; the info panel stays closed until asked', async () => {
    h.create.mockImplementation(async () => {
      const gateway = new FakeGateway(withList([chat()]));
      gateways.push(gateway);
      const person = rosterPerson({ account: 'other', name: 'canario prueba' });
      const participants = { read: async () => ({ patientId: null, participants: [person] }) };
      return new ChatSession(gateway, { read: async () => [] }, participants, () => 'client-1', () => new Date());
    });
    renderPage('/admin/chat?c=a');
    await screen.findByTestId('chat-conversation-pane');
    receive(gateways[0], message(1, 'other', 'CANARIO-134 one'));
    const log = within(screen.getByRole('log'));
    expect((await log.findByText('canario prueba')).className).toContain('capitalize');
    expect(log.getByTestId('person-avatar').textContent).toBe('CP');
    expect(screen.queryByTestId('chat-info-panel')).toBeNull();
    await userEvent.click(screen.getByTestId('chat-info-button'));
    expect(screen.getByTestId('chat-info-panel')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Cerrar' }));
    expect(screen.queryByTestId('chat-info-panel')).toBeNull();
  });

  it('pending while there is no answer', async () => {
    const { gateway } = await openChat();
    gateway.send.mockRejectedValueOnce(new ChatOfflineError('down'));
    await write('CANARIO-134 offline');
    expect(screen.getByText('Pendiente')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Reintentar' })).toBeNull();
  });

  it('refused: "Reintentar" sends again with the same clientId', async () => {
    const { gateway } = await openChat();
    gateway.send.mockRejectedValueOnce(new ChatRefusedError('no'));
    await write('CANARIO-134 refused');
    expect(screen.getByText('No enviado')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    expect(gateway.send.mock.calls.map((c) => c[1])).toEqual(['client-1', 'client-1']);
    expect(screen.queryByText('No enviado')).toBeNull();
    expect(bubbles()).toHaveLength(1);
  });

  it('a page that arrives newest first ends at the latest message', async () => {
    const { gateway } = await openChat();
    const box = screen.getByTestId('chat-scroll');
    // jsdom has no layout: the box is as tall as its messages.
    Object.defineProperty(box, 'scrollHeight', { configurable: true, get: () => bubbles().length * 100 });
    receive(gateway, message(12, 'other', 'CANARIO-134 twelve'));
    receive(gateway, message(11, 'other', 'CANARIO-134 eleven'));
    receive(gateway, message(10, 'other', 'CANARIO-134 ten'));
    expect(box.scrollTop).toBe(300);
  });

  it('the area shrinking keeps the latest message in view, unless the person scrolled up', async () => {
    let resized = () => {};
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback: () => void) { resized = callback; }
      observe() {}
      disconnect() {}
    });
    let height = 400;
    const clientHeight = vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(() => height);
    await openChat();
    const box = screen.getByTestId('chat-scroll');
    Object.defineProperty(box, 'scrollHeight', { configurable: true, get: () => 1000 });
    box.scrollTop = 600; // at the bottom
    height = 350; // the offline strip appears
    resized();
    expect(box.scrollTop).toBe(1000);
    box.scrollTop = 100; // reading older messages
    height = 300;
    resized();
    expect(box.scrollTop).toBe(100);
    clientHeight.mockRestore();
    vi.unstubAllGlobals();
  });

  it('"Ver anteriores" while there is more, gone when the history ends', async () => {
    const { gateway } = await openChat();
    receive(gateway, message(5, 'other', 'CANARIO-134 five'));
    await userEvent.click(screen.getByRole('button', { name: 'Ver anteriores' }));
    expect(gateway.loadOlder).toHaveBeenCalledWith('a');
    expect(screen.queryByRole('button', { name: 'Ver anteriores' })).toBeNull();
  });
});

describe('ConversationPane: read, typing and writing', () => {
  it('hidden tab does not mark as read; marks when it comes back', async () => {
    visibility = 'hidden';
    const { gateway } = await openChat({ lastSeq: 3 });
    receive(gateway, message(4, 'other', 'CANARIO-134 hidden'));
    expect(gateway.markRead).not.toHaveBeenCalled();
    visibility = 'visible';
    act(() => void document.dispatchEvent(new Event('visibilitychange')));
    expect(gateway.markRead).toHaveBeenCalledWith('a', 4);
  });

  it('does not mark before the engine is attached', async () => {
    let attach = () => {};
    serveWith(h.create, async (g) => {
      g.open.mockImplementation(() => new Promise<undefined>((resolve) => (attach = () => resolve(undefined))));
      await withList([chat({ lastSeq: 2 })])(g);
    });
    renderPage('/admin/chat?c=a');
    await screen.findByTestId('chat-conversation-pane');
    expect(gateways[0].markRead).not.toHaveBeenCalled();
    await act(async () => attach());
    expect(gateways[0].markRead).toHaveBeenCalledWith('a', 2);
  });

  it('"Escribiendo…" only for another account, gone after 5 s or with its message', async () => {
    const { gateway } = await openChat();
    vi.useFakeTimers();
    const typing = (account: string) => act(() => gateway.emit({ type: 'typing', conversationId: 'a', account }));
    typing('me');
    expect(screen.queryByText('Escribiendo…')).toBeNull();
    typing('other');
    expect(screen.getByText('Escribiendo…')).toBeTruthy();
    act(() => void vi.advanceTimersByTime(4900));
    expect(screen.getByText('Escribiendo…')).toBeTruthy();
    act(() => void vi.advanceTimersByTime(200));
    expect(screen.queryByText('Escribiendo…')).toBeNull();
    typing('other');
    receive(gateway, message(1, 'other', 'CANARIO-134 arrived'));
    expect(screen.queryByText('Escribiendo…')).toBeNull();
  });

  it('tells the engine that I am writing', async () => {
    const { gateway } = await openChat();
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'C' } });
    expect(gateway.notifyTyping).toHaveBeenCalledWith('a');
  });

  it.each([
    ['closed group', { state: 'closed' as const }],
    ['no write permission', { canWrite: false }],
  ])('%s: notice instead of the box, history readable', async (_name, over) => {
    const { gateway } = await openChat(over);
    receive(gateway, message(1, 'other', 'CANARIO-134 history'));
    expect(screen.getByText('Este grupo está cerrado. Podés leer el historial.')).toBeTruthy();
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.getByText('CANARIO-134 history')).toBeTruthy();
  });

  it('no key: notice instead of the box', async () => {
    const { gateway } = await openChat();
    gateway.send.mockRejectedValueOnce(new ChatKeyUnavailableError('503'));
    await write('CANARIO-134 no key');
    expect(screen.getByText('No se puede escribir ahora. Probá de nuevo en unos minutos.')).toBeTruthy();
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it.each([
    [[], false],
    [[{ account: 'luz', role: 'bot' as const }], true],
  ])('fixed notice, with the assistant line only when a bot is in (%#)', async (participants, withBot) => {
    await openChat({ participants });
    expect(screen.getByText('Solo horarios, documentos y dudas del turno. Acá no se habla de salud.')).toBeTruthy();
    expect(screen.queryByText('En esta conversación participa Luz, asistente virtual.') !== null).toBe(withBot);
  });

  it('header with the case and "Volver" back to the list', async () => {
    await openChat();
    expect(await screen.findByRole('heading', { level: 2, name: 'Equipo · Caso EN1001' })).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Volver' }));
    expect(screen.queryByTestId('chat-conversation-pane')).toBeNull();
  });

  it('both languages', async () => {
    await i18next.changeLanguage('pt-BR');
    const { gateway } = await openChat({ participants: [{ account: 'luz', role: 'bot' }] });
    gateway.send.mockRejectedValueOnce(new ChatRefusedError('no'));
    expect(screen.getByRole('textbox', { name: 'Escreva uma mensagem…' })).toBeTruthy();
    expect(screen.getByText('Só horários, documentos e dúvidas do turno. Aqui não se fala de saúde.')).toBeTruthy();
    expect(screen.getByText('Nesta conversa participa a Luz, assistente virtual.')).toBeTruthy();
    await write('CANARIO-134 pt');
    expect(screen.getByText('Não enviada')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Tentar de novo' })).toBeTruthy();
  });
});
