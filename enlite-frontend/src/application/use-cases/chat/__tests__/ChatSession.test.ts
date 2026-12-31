import { describe, expect, it } from 'vitest';
import type { ChatConversation, ChatMessage, ChatTimelineEntry } from '@domain/entities/Chat';
import type { CaseLabelReader, PatientCaseLabel } from '@domain/repositories/CaseLabelReader';
import type { ParticipantReader, Roster } from '@domain/repositories/ParticipantReader';
import { ChatEvent, ChatGateway, ChatOfflineError, ChatRefusedError } from '@domain/repositories/ChatGateway';
import { unreadOf } from '@domain/value-objects/chatInbox';
import { ChatSession } from '../ChatSession';

const AT = '2026-12-30T10:00:00.000Z';
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

const conversation = (id: string, over: Partial<ChatConversation> = {}): ChatConversation => ({
  id,
  kind: 'case_providers',
  state: 'open',
  canWrite: true,
  externalRef: `ref-${id}`,
  ready: true,
  participants: [],
  lastActivityAt: AT,
  lastSeq: 0,
  readSeq: 0,
  myAccount: 'me',
  ...over,
});

/** Fake engine: `stored` is the history; `mode` says what the next publish does. */
class FakeGateway implements ChatGateway {
  listener: (event: ChatEvent) => void = () => undefined;
  stored: ChatMessage[] = [];
  sent: string[] = [];
  marked: number[] = [];
  mode: 'ok' | 'offline' | 'lost-answer' | 'refuse' = 'ok';
  opening: Promise<void> = Promise.resolve();

  start = async () => undefined;
  stop = () => undefined;
  subscribe = (listener: (event: ChatEvent) => void) => {
    this.listener = listener;
    return () => (this.listener = () => undefined);
  };
  open = async (id: string) => {
    await this.opening;
    this.stored.forEach((message) => this.listener({ type: 'message', conversationId: id, message }));
  };
  peek = async (_id: string): Promise<ChatMessage | null> => null;
  loadOlder = async () => ({ hasMore: false });
  send = async (_id: string, clientId: string, text: string) => {
    this.sent.push(clientId);
    if (this.mode === 'offline') throw new ChatOfflineError();
    if (this.mode === 'refuse') throw new ChatRefusedError();
    const seq = this.stored.length + 1;
    this.stored.push({ seq, account: 'me', sentAt: AT, clientId, text });
    if (this.mode === 'lost-answer') throw new ChatOfflineError();
    return { seq };
  };
  markRead = (_id: string, seq: number) => void this.marked.push(seq);
  notifyTyping = () => undefined;
}

const noRoster: ParticipantReader = { read: async () => ({ patientId: null, participants: [] }) };

const label = (ref: string, over: Partial<PatientCaseLabel> = {}): PatientCaseLabel => ({
  ref,
  caseNumber: 7,
  patientName: null,
  patientNameRedacted: false,
  ...over,
});

async function setup(labels: CaseLabelReader = { read: async () => [] }, items = [conversation('c1')], participants = noRoster) {
  const gateway = new FakeGateway();
  let next = 0;
  const session = new ChatSession(gateway, labels, participants, () => `id-${(next += 1)}`, () => new Date(AT));
  await session.start();
  gateway.listener({ type: 'conversations', items });
  gateway.listener({ type: 'connection', online: true });
  await session.open('c1');
  return { gateway, session };
}

const timeline = (session: ChatSession): ChatTimelineEntry[] => session.getState().timelines.c1 ?? [];

describe('ChatSession', () => {
  it('shows once the same message that comes by send, live and history', async () => {
    const { gateway, session } = await setup();
    const sending = session.send('c1', 'CANARIO-134');
    gateway.listener({ type: 'message', conversationId: 'c1', message: gateway.stored[0] });
    expect(timeline(session)).toHaveLength(1);
    await sending;
    await session.open('c1');
    expect(timeline(session).map((e) => e.seq)).toEqual([1]);
  });

  it('keeps 20 messages, each once, across a drop, and resends only the missing ones', async () => {
    const { gateway, session } = await setup();
    for (let i = 1; i <= 10; i += 1) await session.send('c1', `CANARIO-134 ${i}`);
    gateway.mode = 'lost-answer';
    for (let i = 11; i <= 13; i += 1) await session.send('c1', `CANARIO-134 ${i}`);
    gateway.listener({ type: 'connection', online: false });
    gateway.mode = 'offline';
    for (let i = 14; i <= 20; i += 1) await session.send('c1', `CANARIO-134 ${i}`);
    expect(timeline(session)).toHaveLength(20);

    // the adapter brings what is missing before saying it is online
    gateway.mode = 'ok';
    gateway.sent = [];
    gateway.stored.forEach((message) => gateway.listener({ type: 'message', conversationId: 'c1', message }));
    gateway.listener({ type: 'connection', online: true });
    await settle();

    expect(gateway.sent).toEqual(['id-14', 'id-15', 'id-16', 'id-17', 'id-18', 'id-19', 'id-20']);
    expect(timeline(session).map((e) => e.clientId)).toEqual(Array.from({ length: 20 }, (_, i) => `id-${i + 1}`));
    expect(timeline(session).every((e) => e.seq !== null)).toBe(true);
  });

  it('waits for the open to finish before resending', async () => {
    const { gateway, session } = await setup();
    gateway.mode = 'lost-answer';
    await session.send('c1', 'CANARIO-134');
    gateway.listener({ type: 'connection', online: false });
    let release = () => {};
    gateway.opening = new Promise((resolve) => (release = resolve));
    const opened = session.open('c1');
    gateway.mode = 'ok';
    gateway.sent = [];
    gateway.listener({ type: 'connection', online: true });
    await settle();
    expect(gateway.sent).toEqual([]);
    release();
    await opened;
    await settle();
    expect(gateway.sent).toEqual([]);
    expect(timeline(session)).toHaveLength(1);
  });

  it('marks a refused message as not sent and retries with the same clientId', async () => {
    const { gateway, session } = await setup();
    gateway.mode = 'refuse';
    await session.send('c1', 'CANARIO-134');
    expect(timeline(session)[0]).toMatchObject({ seq: null, status: 'failed' });
    gateway.mode = 'ok';
    await session.retry('c1', 'id-1');
    expect(gateway.sent).toEqual(['id-1', 'id-1']);
    expect(timeline(session)).toMatchObject([{ seq: 1, clientId: 'id-1' }]);
  });

  it('zeroes the unread on markRead and keeps it against an older list', async () => {
    const items = [conversation('c1', { lastSeq: 4, readSeq: 1 })];
    const { gateway, session } = await setup(undefined, items);
    session.markRead('c1');
    expect(unreadOf(session.getState().conversations[0])).toBe(0);
    gateway.listener({ type: 'conversations', items });
    expect(unreadOf(session.getState().conversations[0])).toBe(0);
    expect(gateway.marked).toEqual([4]);
  });

  it('asks case numbers in batches of 100 and only once per reference', async () => {
    const calls: number[] = [];
    const reader: CaseLabelReader = {
      read: async (refs) => {
        calls.push(refs.length);
        return refs.map((ref) => label(ref));
      },
    };
    const items = Array.from({ length: 150 }, (_, i) => conversation(`c${i + 1}`));
    const { gateway, session } = await setup(reader, items);
    gateway.listener({ type: 'conversations', items });
    await settle();
    expect(calls).toEqual([100, 50]);
    expect(session.getState().caseNumbers['ref-c150']).toBe(7);
  });

  it('keeps the list when the case number cannot be read', async () => {
    const { session } = await setup({ read: () => Promise.reject(new Error('down')) });
    await settle();
    expect(session.getState().conversations).toHaveLength(1);
    expect(session.getState().caseNumbers).toEqual({});
  });

  it('stop() empties messages and pending ones, and a late answer writes nothing', async () => {
    const { gateway, session } = await setup();
    await session.send('c1', 'CANARIO-134');
    gateway.mode = 'offline';
    await session.send('c1', 'CANARIO-134');
    gateway.mode = 'ok';
    const late = session.send('c1', 'CANARIO-134');
    session.stop();
    await late;
    expect(session.getState().timelines).toEqual({});
    expect(session.getState().conversations).toEqual([]);
  });

  it('keeps only the patient names that may be shown', async () => {
    const reader: CaseLabelReader = {
      read: async () => [
        label('ref-c1', { patientName: 'Canario Prueba' }),
        label('ref-c2', { patientName: 'Canario Prueba', patientNameRedacted: true }),
        label('ref-c3'),
      ],
    };
    const { session } = await setup(reader, [conversation('c1'), conversation('c2'), conversation('c3')]);
    await settle();
    expect(session.getState().patientNames).toEqual({ 'ref-c1': 'Canario Prueba' });
  });
});

describe('ChatSession: roster', () => {
  const roster: Roster = {
    patientId: null,
    participants: [{ account: null, role: 'member', name: 'Canario Prueba', redacted: false, shifts: [] }],
  };
  const me = { account: 'me', role: 'staff' as const };
  const other = { account: 'usr1', role: 'member' as const };

  function reader() {
    const calls: string[][] = [];
    const answers: Array<() => Promise<Roster>> = [];
    const port: ParticipantReader = {
      read: (conversationId, ref) => {
        calls.push([conversationId, ref]);
        return (answers.shift() ?? (async () => roster))();
      },
    };
    return { calls, answers, port };
  }

  it('is asked on open and again only when the participants change', async () => {
    const { calls, port } = reader();
    const items = [conversation('c1', { participants: [me] }), conversation('c2')];
    const { gateway, session } = await setup(undefined, items, port);
    await settle();
    expect(calls).toEqual([['c1', 'ref-c1']]);
    expect(session.getState().rosters).toEqual({ c1: roster });
    gateway.listener({ type: 'conversations', items: [conversation('c1', { participants: [me], lastSeq: 3 }), items[1]] });
    expect(calls).toHaveLength(1);
    gateway.listener({ type: 'conversations', items: [conversation('c1', { participants: [me, other] }), items[1]] });
    expect(calls).toHaveLength(2);
    await session.open('c1');
    expect(calls).toHaveLength(3);
  });

  it('is asked when the list arrives after the open', async () => {
    const { calls, port } = reader();
    const { gateway } = await setup(undefined, [], port);
    expect(calls).toEqual([]);
    gateway.listener({ type: 'conversations', items: [conversation('c1')] });
    expect(calls).toEqual([['c1', 'ref-c1']]);
  });

  it('is dropped when it cannot be read again, without asking on every list event', async () => {
    const { calls, answers, port } = reader();
    const { gateway, session } = await setup(undefined, [conversation('c1')], port);
    await settle();
    answers.push(() => Promise.reject(new Error('NOT_PARTICIPANT')));
    const items = [conversation('c1', { participants: [other] })];
    gateway.listener({ type: 'conversations', items });
    await settle();
    expect(session.getState().rosters).toEqual({});
    gateway.listener({ type: 'conversations', items });
    expect(calls).toHaveLength(2);
  });

  it('ignores an older answer and one that arrives after stop()', async () => {
    const { answers, port } = reader();
    let late: (value: Roster) => void = () => undefined;
    answers.push(() => new Promise<Roster>((resolve) => (late = resolve)));
    const { gateway, session } = await setup(undefined, [conversation('c1')], port);
    gateway.listener({ type: 'conversations', items: [conversation('c1', { participants: [other] })] });
    await settle();
    late({ patientId: 'old', participants: [] });
    await settle();
    expect(session.getState().rosters.c1).toEqual(roster);

    answers.push(() => new Promise<Roster>((resolve) => (late = resolve)));
    await session.open('c1');
    session.stop();
    late(roster);
    await settle();
    expect(session.getState().rosters).toEqual({});
  });
});

describe('ChatSession: previews', () => {
  const message = (seq: number): ChatMessage => ({ seq, account: 'them', sentAt: AT, clientId: null, text: 'CANARIO-134' });
  const list = (lastSeq: number, over: Partial<ChatConversation> = {}) => [
    conversation('c1', { lastSeq }),
    conversation('c2', { lastSeq, ...over }),
  ];

  it('peeks once per conversation and last seq, never the open one, and again after a failure', async () => {
    const { gateway, session } = await setup();
    const asked: string[] = [];
    let fail = false;
    gateway.peek = async (id) => {
      asked.push(id);
      if (fail) throw new ChatOfflineError();
      return message(session.getState().conversations[1].lastSeq);
    };
    const emit = async (items: ChatConversation[]) => {
      gateway.listener({ type: 'conversations', items });
      await settle();
    };
    await emit(list(3, { ready: false }));
    expect(asked).toEqual([]);
    gateway.listener({ type: 'conversations', items: list(3) });
    await emit(list(3)); // the first peek is still unanswered
    expect(asked).toEqual(['c2']);
    expect(session.getState().previews.c2?.seq).toBe(3);
    fail = true;
    await emit(list(4));
    fail = false;
    await emit(list(4));
    expect(asked).toEqual(['c2', 'c2', 'c2']);
    expect(session.getState().previews.c2?.seq).toBe(4);
  });

  it('writes nothing of a peek answered after stop', async () => {
    const { gateway, session } = await setup();
    let answer = (_: ChatMessage) => {};
    gateway.peek = () => new Promise<ChatMessage>((resolve) => (answer = resolve));
    gateway.listener({ type: 'conversations', items: list(3) });
    session.stop();
    answer(message(3));
    await settle();
    expect(session.getState().previews).toEqual({});
  });
});
