import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatOfflineError, ChatRefusedError, type ChatEvent } from '@domain/repositories/ChatGateway';
import { EngineChatGateway } from '../EngineChatGateway';

/** Double of the SDK: only what our sequence touches. `calls` records the order. */
const sdk = vi.hoisted(() => {
  const calls: string[] = [];
  const state = { connected: true, onSubscribe: (_topic: string) => {}, hold: Promise.resolve(), publish: async (): Promise<unknown> => ({ code: 202, params: { seq: 1 } }) };
  const topics = new Map<string, any>();
  /** Server history by topic. */
  const stored = new Map<string, any[]>();
  /** Like the SDK: data raises `maxMsgSeq` and stays cached, and `recv` is reported right after it. */
  class Topic {
    attached = false;
    max = 0;
    min = 0;
    cache = new Set<number>();
    onData?: (data: unknown) => void;
    onMeta?: (meta: unknown) => void;
    onAllMessagesReceived?: () => void;
    constructor(readonly name: string) {}
    get seq() {
      return Math.max(0, ...(stored.get(this.name) ?? []).map((m) => m.seq));
    }
    startMetaQuery() {
      const query: any = {
        data: null,
        withDesc: () => query,
        withLaterSub: () => query,
        withData: (since?: number, before?: number, limit?: number) => ((query.data = { since, before, limit }), query),
        build: () => query.data,
      };
      return query;
    }
    route(message: any) {
      this.max = Math.max(this.max, message.seq);
      this.min = this.min ? Math.min(this.min, message.seq) : message.seq;
      this.cache.add(message.seq);
      this.onData?.(message);
      this.noteRecv();
    }
    private page({ since = 1, before = Infinity, limit = 0 }) {
      return (stored.get(this.name) ?? []).filter((m) => m.seq >= since && m.seq < before).slice(-limit);
    }
    isSubscribed() {
      return this.attached;
    }
    async subscribe(data: any) {
      calls.push(`subscribe ${this.name}${data?.since ? ` since ${data.since}` : ''}`);
      this.attached = true;
      state.onSubscribe(this.name);
      const hold = state.hold;
      state.hold = Promise.resolve();
      void hold.then(() =>
        setTimeout(() => {
          if (data) this.page(data).forEach((message) => this.route(message));
          this.onAllMessagesReceived?.();
        }, 0),
      );
    }
    async leave() {
      calls.push(`leave ${this.name}`);
      this.attached = false;
    }
    async getMeta(data: any) {
      calls.push(`get ${this.name} before ${data.before}`);
      this.page(data).forEach((message) => this.route(message));
    }
    noteRecv() {
      if (this.attached) calls.push(`recv ${this.name}`);
    }
    createMessage(content: object) {
      return { content };
    }
    publishMessage() {
      return state.publish();
    }
    maxMsgSeq() {
      return this.max;
    }
    minMsgSeq() {
      return this.min;
    }
    msgHasMoreMessages(min: number, max: number) {
      return Array.from({ length: max - min }, (_, i) => min + i).filter((seq) => !this.cache.has(seq));
    }
    async getMessagesPage(_limit: number, gaps: number[]) {
      const page = (stored.get(this.name) ?? []).filter((m) => gaps.includes(m.seq));
      page.forEach((message) => this.route(message));
      return { params: { count: page.length } };
    }
    flushMessage(seq: number) {
      this.cache.delete(seq);
    }
  }
  const topic = (name: string) => {
    if (!topics.has(name)) topics.set(name, new Topic(name));
    return topics.get(name);
  };
  class Engine {
    static last: Engine;
    onConnect?: () => void;
    onDisconnect?: () => void;
    constructor() {
      Engine.last = this;
    }
    enableLogging() {}
    async connect() {
      this.onConnect?.();
    }
    disconnect() {}
    isConnected = () => state.connected;
    async login() {
      calls.push('login');
    }
    getCurrentUserID = () => 'usrME';
    getMeTopic = () => topic('me');
    getTopic = topic;
  }
  return { calls, state, topics, stored, Engine };
});

vi.mock('tinode-sdk', () => ({ Tinode: sdk.Engine }));

const entry = (id: string) => ({
  id,
  topicId: `grp${id}`,
  kind: 'case_providers' as const,
  state: 'open' as const,
  canWrite: true,
  externalRef: null,
  participants: [],
});
const KEY = 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=';

async function started() {
  const keys = vi.fn(async () => ({ currentVersion: 1, keys: [{ version: 1, key: KEY }] }));
  let token = 0;
  const gateway = new EngineChatGateway({
    baseUrl: 'https://chat.test',
    apiKey: 'test',
    getToken: async () => {
      sdk.calls.push('token');
      return `token-${++token}`;
    },
    api: {
      conversations: async () => {
        sdk.calls.push('directory');
        return [entry('a'), entry('b')];
      },
      keys,
    },
  });
  const events: ChatEvent[] = [];
  gateway.subscribe((event) => {
    events.push(event);
    if (event.type === 'connection') sdk.calls.push(`online ${event.online}`);
  });
  await gateway.start();
  return { gateway, keys, events };
}

const drop = () => {
  sdk.topics.forEach((t) => (t.attached = false));
  sdk.Engine.last.onDisconnect?.();
};

beforeEach(() => {
  sdk.calls.length = 0;
  sdk.topics.clear();
  sdk.stored.clear();
  sdk.state.connected = true;
  sdk.state.onSubscribe = () => {};
  sdk.state.hold = Promise.resolve();
  sdk.state.publish = async () => ({ code: 202, params: { seq: 1 } });
});

describe('EngineChatGateway', () => {
  it('redoes the whole sign-in, with a new token, on the second connection', async () => {
    const { gateway } = await started();
    await gateway.open('a');
    drop();
    sdk.calls.length = 0;
    sdk.Engine.last.onConnect?.();
    await vi.waitFor(() => expect(sdk.calls).toContain('online true'));
    expect(sdk.calls).toEqual(['token', 'login', 'subscribe me', 'directory', 'subscribe grpa', 'online true']);
  });

  it('leaves the previous conversation before subscribing the next', async () => {
    const { gateway } = await started();
    await gateway.open('a');
    sdk.calls.length = 0;
    await gateway.open('b');
    expect(sdk.calls).toEqual(['leave grpa', 'subscribe grpb']);
  });

  it('turns the three outcomes of a publish into seq, refused and offline', async () => {
    const { gateway } = await started();
    await gateway.open('a');
    const send = () => gateway.send('a', 'client-1', 'CANARIO-134 outcome');
    expect(await send()).toEqual({ seq: 1 });
    sdk.state.publish = async () => undefined;
    await expect(send()).rejects.toBeInstanceOf(ChatRefusedError);
    sdk.state.connected = false;
    await expect(send()).rejects.toBeInstanceOf(ChatOfflineError);
    sdk.state.publish = async () => Promise.reject(new Error('dropped'));
    await expect(send()).rejects.toBeInstanceOf(ChatOfflineError);
  });

  it.each([
    ['the owner', 'usrOWNER', 2],
    ['anybody else', 'usrOTHER', 1],
  ])('a rotation notice from %s', async (_, from, fetches) => {
    const { gateway, keys, events } = await started();
    await gateway.open('a');
    const topic = sdk.topics.get('grpa');
    topic.onMeta({ sub: [{ user: 'usrOWNER', acs: { isOwner: () => true } }] });
    topic.onData({ seq: 1, from, head: { 'x-key-rotated': 2 }, content: { type: 'key_rotated' } });
    await gateway.send('a', 'client-1', 'CANARIO-134 after notice');
    expect(keys).toHaveBeenCalledTimes(fetches);
    expect(events.filter((e) => e.type === 'message')).toEqual([]);
  });
});

/** Server history of `grpa`, up to `last`. */
const history = (last: number, from = 'usrOTHER') =>
  sdk.stored.set(
    'grpa',
    Array.from({ length: last }, (_, i) => ({ seq: i + 1, from, head: { 'x-key-version': 1 }, content: { enc: 'AAAA' } })),
  );
const range = (last: number) => Array.from({ length: last }, (_, i) => i + 1);
const delivered = (events: ChatEvent[]) =>
  [...new Set(events.flatMap((e) => (e.type === 'message' && e.conversationId === 'a' ? [e.message.seq] : [])))].sort(
    (x, y) => x - y,
  );
const times = (call: string) => sdk.calls.filter((c) => c === call).length;

describe('EngineChatGateway: peek', () => {
  it('reads the newest message, skipping a rotation notice, without reporting it as received', async () => {
    history(3);
    sdk.stored.get('grpa')!.push({ seq: 4, from: 'usrOWNER', head: { 'x-key-rotated': 2 }, content: {} });
    const { gateway, events } = await started();
    sdk.calls.length = 0;
    expect(await gateway.peek('a')).toMatchObject({ seq: 3, account: 'OTHER' });
    expect(sdk.calls).toEqual(['subscribe grpa', 'leave grpa']);
    expect(delivered(events)).toEqual([]);
    await gateway.open('a');
    expect(sdk.calls).toContain('recv grpa');
  });

  it('asks for the newest page on the first open after a peek', async () => {
    history(3);
    const { gateway, events } = await started();
    await gateway.peek('a');
    sdk.calls.length = 0;
    await gateway.open('a');
    expect(sdk.calls).toContain('subscribe grpa');
    expect(delivered(events)).toEqual(range(3));
  });

  it('neither subscribes nor leaves the open conversation', async () => {
    history(3);
    const { gateway } = await started();
    await gateway.open('a');
    sdk.calls.length = 0;
    expect(await gateway.peek('a')).toBeNull();
    expect(sdk.calls).toEqual([]);
  });

  it('loses nothing on reopening after what arrived while closed was peeked', async () => {
    history(3);
    const { gateway, events } = await started();
    await gateway.open('a');
    await gateway.open('b');
    history(10);
    await gateway.peek('a');
    history(50);
    sdk.calls.length = 0;
    await gateway.open('a');
    expect(sdk.calls).toContain('subscribe grpa since 4');
    expect(delivered(events)).toEqual(range(50));
  });

  it('loads older messages from what is on screen, not from what a peek read', async () => {
    history(10);
    const { gateway, events } = await started();
    await gateway.peek('a');
    history(50);
    await gateway.open('a');
    expect(await gateway.loadOlder('a')).toEqual({ hasMore: true });
    expect(await gateway.loadOlder('a')).toEqual({ hasMore: false });
    expect(delivered(events)).toEqual(range(50));
  });

  /** Runs `then` in the middle of the first peek of `topic`. */
  const duringPeek = (topic: string, then: () => Promise<void>) =>
    new Promise<void>((resolve, reject) => {
      sdk.state.onSubscribe = (name) => {
        if (name !== topic) return;
        sdk.state.onSubscribe = () => {};
        then().then(resolve, reject);
      };
    });

  it('lets an open pass the pending peeks, and a send not wait for them', async () => {
    const { gateway } = await started();
    const opened = duringPeek('grpb', () => gateway.open('a'));
    const peeks = Array.from({ length: 100 }, () => gateway.peek('b'));
    await opened;
    expect(times('leave grpb')).toBeLessThanOrEqual(1);
    await gateway.send('a', 'client-1', 'CANARIO-134');
    expect(times('leave grpb')).toBeLessThanOrEqual(2);
    await Promise.all(peeks);
    expect(times('leave grpb')).toBe(100);
  });

  it('starts no peek while an open is pending', async () => {
    const { gateway } = await started();
    let release = () => {};
    sdk.state.hold = new Promise((resolve) => (release = resolve));
    const opened = gateway.open('a'); // holds its own history
    const peek = gateway.peek('b');
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(sdk.calls).not.toContain('subscribe grpb');
    release();
    await Promise.all([opened, peek]);
    expect(sdk.calls).toContain('subscribe grpb');
  });

  it('ends a peek of the same conversation before opening it', async () => {
    history(3);
    const { gateway } = await started();
    const opened = duringPeek('grpa', () => gateway.open('a'));
    sdk.calls.length = 0;
    await Promise.all([gateway.peek('a'), opened]);
    expect(sdk.calls.filter((c) => !c.startsWith('recv'))).toEqual(['subscribe grpa', 'leave grpa', 'subscribe grpa']);
    expect(sdk.topics.get('grpa').attached).toBe(true);
  });
});
