import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import i18next from 'i18next';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { ChatState } from '@application/use-cases/chat/ChatSession';
import type { ChatMessage } from '@domain/entities/Chat';
import { ConversationList } from '../ConversationList';
import { conversation, ids, initI18n, rows } from './chatHarness';

beforeAll(initI18n);

const participants = [
  { account: 'me', role: 'staff' as const },
  { account: 'at', role: 'member' as const },
  { account: 'coord', role: 'staff' as const },
  { account: 'luz', role: 'bot' as const },
];

const message = (account: string, text: string | null, seq = 1): ChatMessage => ({
  seq,
  account,
  sentAt: '2026-12-01T12:00:00.000Z',
  clientId: null,
  text,
});

const stateOf = (over: Partial<ChatState>): ChatState => ({
  online: true,
  conversations: [],
  caseNumbers: { 'ref-a': 1001, 'ref-b': 1002 },
  patientNames: {},
  rosters: {},
  openId: null,
  openedId: null,
  keyUnavailable: {},
  timelines: {},
  previews: {},
  receipts: {},
  typing: {},
  ...over,
});

let search = '';
function Probe() {
  search = useLocation().search;
  return null;
}

function renderList(state: ChatState, url = '/admin/chat', selectedId: string | null = null) {
  return render(
    <I18nextProvider i18n={i18next}>
      <MemoryRouter initialEntries={[url]}>
        <ConversationList state={state} selectedId={selectedId} onSelect={vi.fn()} />
        <Probe />
      </MemoryRouter>
    </I18nextProvider>,
  );
}

const previewText = () => screen.queryByTestId('chat-row-preview')?.textContent ?? null;

describe('ConversationList', () => {
  it.each([
    ['me', 'CANARIO-134 hola', 'Vos: CANARIO-134 hola'],
    ['at', 'CANARIO-134 hola', 'Prestador: CANARIO-134 hola'],
    ['coord', 'CANARIO-134 hola', 'Coordinación: CANARIO-134 hola'],
    ['luz', 'CANARIO-134 hola', 'Luz: CANARIO-134 hola'],
    ['left', 'CANARIO-134 hola', 'Participante: CANARIO-134 hola'],
    ['at', null, 'Mensaje no disponible'],
  ])('prefixes the preview by who wrote (%s, %s)', (account, text, expected) => {
    renderList(
      stateOf({
        conversations: [conversation('a', { participants, lastSeq: 1, readSeq: 1 })],
        previews: { a: message(account, text) },
      }),
    );
    expect(previewText()).toBe(expected);
  });

  it('prefers the newest confirmed message of the timeline and keeps title and preview masked', () => {
    renderList(
      stateOf({
        conversations: [conversation('a', { participants })],
        previews: { a: message('at', 'CANARIO-134 vieja', 1) },
        timelines: { a: [message('me', 'CANARIO-134 nueva', 2)] },
      }),
    );
    expect(previewText()).toBe('Vos: CANARIO-134 nueva');
    for (const id of ['chat-row-title', 'chat-row-preview']) {
      expect(screen.getByTestId(id).closest('[data-clarity-mask="True"]')).not.toBeNull();
    }
  });

  it('shows no preview line without a message', () => {
    renderList(stateOf({ conversations: [conversation('a')] }));
    expect(rows()).toHaveLength(1);
    expect(previewText()).toBeNull();
    expect(screen.queryByTestId('chat-row-unread')).toBeNull();
  });

  it('titles the team by patient, else by case number, and says when in short form', () => {
    const yesterday = new Date(Date.now() - 86_400_000).toISOString();
    renderList(
      stateOf({
        conversations: [conversation('a', { lastActivityAt: yesterday }), conversation('b', { ready: false })],
        patientNames: { 'ref-a': 'canario prueba' },
      }),
    );
    const [a, b] = ['a', 'b'].map((id) => rows().find((r) => r.getAttribute('data-conversation-id') === id)!);
    const title = within(a).getByTestId('chat-row-title');
    expect(title.textContent).toBe('Equipo · canario prueba');
    expect(title.className).toContain('capitalize');
    expect(within(a).getByTestId('person-avatar').textContent).toBe('CP');
    expect(within(a).getByTestId('chat-row-time').textContent).toBe('Ayer');
    expect(within(b).getByTestId('chat-row-title').textContent).toBe('Equipo · Caso EN1002');
    expect(within(b).getByTestId('chat-row-title').className).not.toContain('capitalize');
    expect(within(b).getByTestId('person-avatar').textContent).toBe('02');
    expect((b as HTMLButtonElement).disabled).toBe(true);
    expect(within(b).getByText('Grupo en preparación')).toBeTruthy();
  });

  it('counts the unread, discounting my read receipt', () => {
    renderList(
      stateOf({
        conversations: [
          conversation('a', { lastSeq: 150 }),
          conversation('b', { lastSeq: 5, readSeq: 1 }),
        ],
        receipts: { b: [{ account: 'me', kind: 'read', seq: 3 }] },
      }),
    );
    expect(screen.getAllByTestId('chat-row-unread').map((n) => n.textContent)).toEqual(['99+', '2']);
    expect(screen.getByRole('button', { name: /EN1002.*No leídas: 2/ })).toBeTruthy();
  });

  it('keeps the filter in the URL, preserving the open conversation', async () => {
    const conversations = [conversation('a', { lastSeq: 2 }), conversation('b'), conversation('fam', { kind: 'case_family' })];
    renderList(stateOf({ conversations }), '/admin/chat?c=b', 'b');
    expect(ids()).toEqual(['a', 'b']);

    await userEvent.click(screen.getByRole('button', { name: 'No leídos' }));
    expect(search).toBe('?c=b&f=unread');
    expect(screen.getByRole('button', { name: 'No leídos' }).getAttribute('aria-pressed')).toBe('true');
    expect(ids()).toEqual(['a', 'b']);

    await userEvent.click(screen.getByRole('button', { name: 'Todos' }));
    expect(search).toBe('?c=b');
  });

  it('says the inbox is up to date when nothing is unread', () => {
    renderList(stateOf({ conversations: [conversation('a')] }), '/admin/chat?f=unread');
    expect(rows()).toHaveLength(0);
    expect(screen.getByTestId('chat-empty-unread').textContent).toBe(
      'No tenés mensajes sin leerCuando alguien te escriba, lo vas a ver acá.',
    );
    expect(screen.queryByTestId('chat-empty')).toBeNull();
  });
});
