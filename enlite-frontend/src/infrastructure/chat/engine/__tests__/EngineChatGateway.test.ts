import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatOfflineError, ChatRefusedError, type ChatEvent } from '@domain/repositories/ChatGateway';
import { EngineChatGateway } from '../EngineChatGateway';

/** Double of the SDK: only what our sequence touches. `calls` records the order. */
const sdk = vi.hoisted(() => {
  const calls: string[] = [];
  const state = { connected: true, publish: async (): Promise<unknown> => ({ code: 202, params: { seq: 1 } }) };
  const topics = new Map<string, any>();
  const query: any = { build: () => ({}) };
  for (const name of ['withDesc', 'withLaterSub', 'withLaterData', 'withEarlierData']) query[name] = () => query;
  const topic = (name: string) => {
    let existing = topics.get(name);
    if (!existing) {
      existing = {
        name,
        attached: false,
        startMetaQuery: () => query,
        isSubscribed: () => existing.attached,
        subscribe: async () => {
          calls.push(`subscribe ${name}`);
          existing.attached = true;
          setTimeout(() => existing.onAllMessagesReceived?.(), 0);
        },
        leave: async () => {
          calls.push(`leave ${name}`);
          existing.attached = false;
        },
        createMessage: (content: object) => ({ content }),
        publishMessage: () => state.publish(),
        maxMsgSeq: () => 0,
        msgHasMoreMessages: () => [],
      };
      topics.set(name, existing);
    }
    return existing;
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
  return { calls, state, topics, Engine };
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
  sdk.state.connected = true;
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
