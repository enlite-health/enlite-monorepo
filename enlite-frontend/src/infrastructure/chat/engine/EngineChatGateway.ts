/**
 * `ChatGateway` over the chat engine SDK. The transport reconnects by itself; sign-in and subscriptions do not come
 * back, so every `onConnect` redoes them. Nothing is persisted and nothing is logged.
 */
import { Tinode, type EngineData, type EngineInfo, type EngineSub, type EngineTopic } from 'tinode-sdk';
import type { ChatConversation, ChatMessage, ChatReceipt } from '@domain/entities/Chat';
import { ChatOfflineError, ChatRefusedError, type ChatEvent, type ChatGateway } from '@domain/repositories/ChatGateway';
import { ChatCipher } from '../ChatCipher';
import type { ChatServiceApi, DirectoryEntry } from '../ChatServiceApi';
import { bare, decode, isRotationNotice, readNewest } from './peek';

const PAGE = 24;
const GAP_PAGE = 100;
const REFETCH_EVERY_MS = 1000;
const TYPING_EVERY_MS = 3000;

export interface EngineChatGatewayConfig {
  baseUrl: string;
  apiKey: string;
  getToken: () => Promise<string | null>;
  api: Pick<ChatServiceApi, 'conversations' | 'keys'>;
}

interface Room {
  cipher: ChatCipher;
  /** Accounts that own the topic: only their rotation notice counts. */
  owners: Set<string>;
}

const noop = () => undefined;
/** The SDK routes packets on `setTimeout`: let them land. */
const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

export class EngineChatGateway implements ChatGateway {
  private engine: Tinode | null = null;
  private readonly listeners = new Set<(event: ChatEvent) => void>();
  private directory = new Map<string, DirectoryEntry>();
  private readonly rooms = new Map<string, Room>();
  private readonly waiting = new Set<() => void>();
  private openId: string | null = null;
  private current: EngineTopic | null = null;
  /** Opens and reopens run one at a time, so a `leave` always comes before the next `subscribe`. */
  private queue: Promise<unknown> = Promise.resolve();
  /** Previews run one at a time, apart from `queue`: `open` and `send` do not wait for the pending ones. */
  private peeks: Promise<unknown> = Promise.resolve();
  private peeking: { topicId: string; done: Promise<unknown> } | null = null;
  /**
   * By topic, the `seq` range handed to the timeline. The SDK's own `maxMsgSeq`/`minMsgSeq` also count what a
   * preview read, so they would hide messages that are not on the screen.
   */
  private readonly delivered = new Map<string, { oldest: number; newest: number }>();
  /** Messages are decrypted and emitted in arrival order. */
  private inbox: Promise<unknown> = Promise.resolve();
  private first: { resolve: () => void; reject: (error: Error) => void } | null = null;
  private connection = 0;
  private fetchedAt = 0;
  private refetch: ReturnType<typeof setTimeout> | null = null;
  private typedAt = 0;

  constructor(private readonly config: EngineChatGatewayConfig) {}

  start(): Promise<void> {
    const url = new URL(this.config.baseUrl);
    const engine = new Tinode({
      appName: 'EnlitePanel',
      host: url.host,
      apiKey: this.config.apiKey,
      transport: 'ws',
      secure: url.protocol === 'https:',
      persist: false,
    });
    engine.enableLogging(false);
    this.engine = engine;
    return new Promise((resolve, reject) => {
      this.first = { resolve, reject };
      engine.onConnect = () => void this.onConnect(engine);
      engine.onDisconnect = () => this.onDisconnect(engine);
      engine.connect().catch(() => this.failStart(new ChatOfflineError('no connection')));
    });
  }

  stop(): void {
    const engine = this.engine;
    this.engine = null;
    this.failStart(new ChatOfflineError('stopped'));
    if (this.refetch) clearTimeout(this.refetch);
    this.refetch = null;
    this.release();
    this.rooms.clear();
    this.directory.clear();
    this.delivered.clear();
    this.openId = null;
    engine?.disconnect();
  }

  subscribe(listener: (event: ChatEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  open(conversationId: string): Promise<void> {
    this.openId = conversationId;
    return this.enqueue(() => this.attach(conversationId, false));
  }

  peek(conversationId: string): Promise<ChatMessage | null> {
    const next = this.peeks.then(() => this.startPeek(conversationId));
    this.peeks = next.catch(noop);
    return next;
  }

  async loadOlder(conversationId: string): Promise<{ hasMore: boolean }> {
    const topic = this.attached(conversationId);
    if (!topic) throw new ChatOfflineError('conversation not attached');
    const before = this.delivered.get(topic.name)?.oldest;
    await topic.getMeta(topic.startMetaQuery().withData(undefined, before, PAGE).build()).catch(() => {
      throw this.failure();
    });
    await tick();
    await this.inbox;
    return { hasMore: (this.delivered.get(topic.name)?.oldest ?? 0) > 1 };
  }

  async send(conversationId: string, clientId: string, text: string): Promise<{ seq: number }> {
    await this.queue;
    const engine = this.engine;
    const topic = this.attached(conversationId);
    if (!engine || !topic) throw new ChatOfflineError('conversation not attached');
    const { version, enc } = await this.room(conversationId).cipher.seal(text, topic.name, bare(engine.getCurrentUserID()));
    const message = topic.createMessage({ enc }, false);
    message.head = { 'x-key-version': version, 'x-client-id': clientId };
    const reply = await topic.publishMessage(message).catch(noop);
    if (reply?.code === 202 && reply.params?.seq) return { seq: reply.params.seq };
    throw this.failure();
  }

  markRead(conversationId: string, seq: number): void {
    this.attached(conversationId)?.noteRead(seq);
  }

  notifyTyping(conversationId: string): void {
    const topic = this.attached(conversationId);
    if (!topic || Date.now() - this.typedAt < TYPING_EVERY_MS) return;
    this.typedAt = Date.now();
    topic.noteKeyPress();
  }

  /** With the transport up the engine said no; without it there was no answer. */
  private failure(): Error {
    return this.engine?.isConnected()
      ? new ChatRefusedError('refused by the engine')
      : new ChatOfflineError('no connection');
  }

  private emit(event: ChatEvent): void {
    if (this.engine) this.listeners.forEach((listener) => listener(event));
  }

  private async onConnect(engine: Tinode): Promise<void> {
    const connection = ++this.connection;
    const alive = () => this.engine === engine && this.connection === connection;
    try {
      const token = await this.config.getToken();
      if (!token) throw new ChatRefusedError('not signed in');
      await engine.login('basic', btoa(token));
      const me = engine.getMeTopic();
      me.onContactUpdate = () => this.emitList();
      me.onSubsUpdated = (names) => {
        const known = new Set([...this.directory.values()].map((entry) => entry.topicId));
        if (names.some((name) => name.startsWith('grp') && !known.has(name))) this.scheduleRefetch();
        else this.emitList();
      };
      await me.subscribe(me.startMetaQuery().withLaterSub().withDesc().build());
      await this.loadDirectory();
      const openId = this.openId;
      // A conversation that does not come back must not keep the whole screen offline.
      if (alive() && openId) await this.enqueue(() => this.attach(openId, true)).catch(noop);
      if (!alive()) return;
      this.emit({ type: 'connection', online: true });
      this.first?.resolve();
      this.first = null;
    } catch (error) {
      // shortcut: after the first list, a failed reconnect stays offline until the transport drops again.
      if (alive()) this.failStart(error instanceof ChatRefusedError ? error : new ChatOfflineError('sign-in failed'));
    }
  }

  private onDisconnect(engine: Tinode): void {
    if (this.engine !== engine) return;
    this.connection += 1;
    this.release();
    this.emit({ type: 'connection', online: false });
  }

  private failStart(error: Error): void {
    const first = this.first;
    if (!first) return;
    this.first = null;
    first.reject(error);
    this.engine?.disconnect();
  }

  /** Nothing is attached any more: whoever waited for history stops waiting. */
  private release(): void {
    this.current = null;
    this.waiting.forEach((resolve) => resolve());
    this.waiting.clear();
  }

  private async loadDirectory(): Promise<void> {
    this.fetchedAt = Date.now();
    const entries = await this.config.api.conversations();
    this.directory = new Map(entries.map((entry) => [entry.id, entry]));
    this.emitList();
  }

  private scheduleRefetch(): void {
    if (this.refetch) return;
    const wait = Math.max(0, this.fetchedAt + REFETCH_EVERY_MS - Date.now());
    this.refetch = setTimeout(() => {
      this.refetch = null;
      this.loadDirectory().catch(noop);
    }, wait);
  }

  private emitList(): void {
    const engine = this.engine;
    if (!engine || !this.fetchedAt) return;
    const myAccount = bare(engine.getCurrentUserID());
    const items = [...this.directory.values()].map(({ topicId, ...entry }): ChatConversation => {
      const topic = topicId ? engine.getTopic(topicId) : null;
      return {
        ...entry,
        ready: topic !== null,
        lastActivityAt: topic?.touched ? new Date(topic.touched).toISOString() : null,
        lastSeq: topic?.seq ?? 0,
        readSeq: topic?.read ?? 0,
        myAccount,
      };
    });
    this.emit({ type: 'conversations', items });
  }

  private enqueue(job: () => Promise<void>): Promise<void> {
    const next = this.queue.then(job, job);
    this.queue = next.catch(noop);
    return next;
  }

  private room(conversationId: string): Room {
    let room = this.rooms.get(conversationId);
    if (!room) {
      room = { cipher: new ChatCipher(() => this.config.api.keys(conversationId)), owners: new Set() };
      this.rooms.set(conversationId, room);
    }
    return room;
  }

  private attached(conversationId: string): EngineTopic | null {
    const topic = this.current;
    return topic?.isSubscribed() && topic.name === this.directory.get(conversationId)?.topicId ? topic : null;
  }

  private async startPeek(conversationId: string): Promise<ChatMessage | null> {
    // A pending open goes first.
    for (let seen: Promise<unknown> | null = null; seen !== this.queue; ) await (seen = this.queue);
    const engine = this.engine;
    const topicId = this.directory.get(conversationId)?.topicId;
    if (!engine || !topicId || this.openId === conversationId || this.current?.name === topicId) return null;
    const topic = engine.getTopic(topicId);
    if (topic.isSubscribed()) return null;
    const reading = this.readPreview(topic, conversationId, engine.getCurrentUserID());
    this.peeking = { topicId, done: reading.catch(noop) };
    return reading;
  }

  private async readPreview(topic: EngineTopic, conversationId: string, me: string): Promise<ChatMessage | null> {
    const { cipher } = this.room(conversationId);
    await cipher.refresh().catch(noop);
    const { data, complete } = await readNewest(topic, this.waiting);
    // Out of the SDK cache again, or `fillGap` would take them for messages already on the screen.
    const had = this.delivered.get(topic.name)?.newest ?? 0;
    data.filter(({ seq }) => seq > had).forEach(({ seq }) => topic.flushMessage(seq));
    if (!complete) throw this.failure();
    const [newest] = data.filter((item) => !isRotationNotice(item)).sort((a, b) => b.seq - a.seq);
    return newest ? decode(cipher, topic.name, me, newest) : null;
  }

  private async attach(conversationId: string, reconnected: boolean): Promise<void> {
    // The person may have moved on while this one waited its turn.
    if (this.openId !== conversationId) return;
    const engine = this.engine;
    if (!engine) throw new ChatOfflineError('stopped');
    const topicId = this.directory.get(conversationId)?.topicId;
    if (!topicId) throw new ChatRefusedError('conversation without topic');
    // A preview of this topic ends first: its `leave` would undo our `subscribe`.
    if (this.peeking?.topicId === topicId) {
      await this.peeking.done;
      if (this.openId !== conversationId) return;
    }
    if (this.current && this.current.name !== topicId) {
      if (this.current.isSubscribed()) await this.current.leave().catch(noop);
      this.current = null;
    }
    // Without a key the conversation still opens, as unavailable; `send` asks again and refuses.
    await this.room(conversationId).cipher.refresh().catch(noop);
    const topic = engine.getTopic(topicId);
    this.listen(topic, conversationId);
    if (topic.isSubscribed()) {
      this.current = topic;
      return;
    }
    const had = this.delivered.get(topicId)?.newest ?? 0;
    const history = new Promise<void>((resolve) => {
      this.waiting.add(resolve);
      topic.onAllMessagesReceived = () => resolve();
    });
    const since = had > 0 ? had + 1 : undefined;
    const query = topic.startMetaQuery().withDesc().withLaterSub().withData(since, undefined, PAGE).build();
    await topic.subscribe(query).catch(noop);
    if (!topic.isSubscribed()) throw this.failure();
    this.current = topic;
    await history;
    if (reconnected || had > 0) await this.fillGap(topic, had + 1);
    await this.inbox;
  }

  /** What arrived while away and did not fit in the page of the subscription. */
  private async fillGap(topic: EngineTopic, min: number): Promise<void> {
    for (;;) {
      const max = (topic.seq ?? 0) + 1;
      const gaps = topic.msgHasMoreMessages(min, max, true);
      if (!gaps.length) return;
      const page = await topic.getMessagesPage(GAP_PAGE, gaps, min, max, true).catch(() => {
        throw this.failure();
      });
      await tick();
      if (!page?.params?.count) return;
    }
  }

  private listen(topic: EngineTopic, conversationId: string): void {
    // A preview muted it on this instance: back to the SDK's own.
    delete (topic as Partial<EngineTopic>).noteRecv;
    topic.onData = (data) => {
      if (!data?.seq) return;
      this.inbox = this.inbox.then(() => this.receive(topic.name, conversationId, data)).catch(noop);
    };
    topic.onMeta = (meta) => meta.sub?.forEach((sub) => this.member(conversationId, sub));
    topic.onInfo = (info) => this.info(conversationId, info);
  }

  private member(conversationId: string, sub: EngineSub): void {
    if (!sub.user || sub.deleted) return;
    if (sub.acs?.isOwner()) this.room(conversationId).owners.add(sub.user);
    if (sub.recv) this.receipt(conversationId, sub.user, 'received', sub.recv);
    if (sub.read) this.receipt(conversationId, sub.user, 'read', sub.read);
  }

  private info(conversationId: string, { what, from, seq }: EngineInfo): void {
    if (what === 'kp') this.emit({ type: 'typing', conversationId, account: bare(from) });
    else if (seq && (what === 'read' || what === 'recv')) {
      this.receipt(conversationId, from, what === 'recv' ? 'received' : 'read', seq);
    }
  }

  private receipt(conversationId: string, user: string, kind: ChatReceipt['kind'], seq: number): void {
    this.emit({ type: 'receipt', conversationId, account: bare(user), kind, seq });
  }

  private async receive(topicName: string, conversationId: string, data: EngineData): Promise<void> {
    const engine = this.engine;
    const { seq } = data;
    if (!engine || !seq) return;
    const range = this.delivered.get(topicName);
    this.delivered.set(topicName, {
      oldest: Math.min(range?.oldest ?? seq, seq),
      newest: Math.max(range?.newest ?? seq, seq),
    });
    const { cipher, owners } = this.room(conversationId);
    // Anyone can write the rotation header, so only the owner's notice counts.
    if (isRotationNotice(data)) {
      if (data.from && owners.has(data.from)) cipher.markStale();
      return;
    }
    const message = await decode(cipher, topicName, engine.getCurrentUserID(), { ...data, seq });
    this.emit({ type: 'message', conversationId, message });
  }
}
