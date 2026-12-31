/** State of the panel chat while the page is open. Everything lives in memory and `stop()` drops it. */
import type {
  ChatConversation,
  ChatMessage,
  ChatReceipt,
  ChatTimelineEntry,
  PendingChatMessage,
} from '@domain/entities/Chat';
import type { CaseLabelReader } from '@domain/repositories/CaseLabelReader';
import { ChatEvent, ChatGateway, ChatKeyUnavailableError, ChatOfflineError } from '@domain/repositories/ChatGateway';
import type { ParticipantReader, Roster } from '@domain/repositories/ParticipantReader';
import { previewOf } from '@domain/value-objects/chatInbox';
import { patientNameOf } from '@domain/value-objects/chatNames';
import { mergeBySeq, pendingToResend } from '@domain/value-objects/chatTimeline';

const LABEL_BATCH = 100;

export interface ChatState {
  online: boolean;
  conversations: ChatConversation[];
  /** By `externalRef`. Absent = not known (yet), `null` = patient without a number. */
  caseNumbers: Record<string, number | null>;
  /** By `externalRef`: only the names that may be shown. */
  patientNames: Record<string, string>;
  /** By conversation. Absent = the screen labels people by role. */
  rosters: Record<string, Roster>;
  openId: string | null;
  /** The engine is attached to it: only then a read mark reaches the server. */
  openedId: string | null;
  /** By conversation: the last send found no key. */
  keyUnavailable: Record<string, boolean>;
  timelines: Record<string, ChatTimelineEntry[]>;
  /** By conversation: newest message of one that was not opened, for the list. */
  previews: Record<string, ChatMessage>;
  receipts: Record<string, ChatReceipt[]>;
  typing: Record<string, { account: string; at: string }>;
}

export const emptyState = (): ChatState => ({
  online: false,
  conversations: [],
  caseNumbers: {},
  patientNames: {},
  rosters: {},
  openId: null,
  openedId: null,
  keyUnavailable: {},
  timelines: {},
  previews: {},
  receipts: {},
  typing: {},
});

export class ChatSession {
  private state = emptyState();
  private readonly listeners = new Set<() => void>();
  private readonly askedRefs = new Set<string>();
  /** By conversation: the last roster request; its answer is the only one that counts. */
  private readonly askedRosters = new Map<string, { participants: string }>();
  /** By conversation: the `lastSeq` already peeked. */
  private readonly askedPeeks = new Map<string, number>();
  private readonly sending = new Map<string, Promise<void>>();
  private readonly readSeqs = new Map<string, number>();
  private opening: Promise<boolean> = Promise.resolve(true);
  private unsubscribe: (() => void) | null = null;
  /** Bumped by `stop()`: a late answer of a previous run writes nothing. */
  private run = 0;

  constructor(
    private readonly gateway: ChatGateway,
    private readonly caseLabels: CaseLabelReader,
    private readonly participants: ParticipantReader,
    private readonly newId: () => string,
    private readonly now: () => Date,
  ) {}

  getState(): ChatState {
    return this.state;
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async start(): Promise<void> {
    this.unsubscribe?.();
    this.unsubscribe = this.gateway.subscribe((event) => this.apply(event));
    await this.gateway.start();
  }

  stop(): void {
    this.run += 1;
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.gateway.stop();
    this.askedRefs.clear();
    this.askedRosters.clear();
    this.askedPeeks.clear();
    this.sending.clear();
    this.readSeqs.clear();
    this.opening = Promise.resolve(true);
    this.patch(emptyState());
  }

  async open(conversationId: string): Promise<void> {
    const run = this.run;
    this.patch({ openId: conversationId, openedId: null, keyUnavailable: {} });
    this.askedRosters.delete(conversationId);
    this.readRoster();
    const opened = this.gateway.open(conversationId);
    this.opening = opened.then(
      () => true,
      () => false,
    );
    await opened;
    if (run === this.run && this.state.openId === conversationId) this.patch({ openedId: conversationId });
    await this.resend(conversationId);
  }

  loadOlder(conversationId: string): Promise<{ hasMore: boolean }> {
    return this.gateway.loadOlder(conversationId);
  }

  send(conversationId: string, text: string): Promise<void> {
    const conversation = this.state.conversations.find((c) => c.id === conversationId);
    if (!conversation) return Promise.resolve();
    const message: PendingChatMessage = {
      seq: null,
      account: conversation.myAccount,
      sentAt: this.now().toISOString(),
      clientId: this.newId(),
      text,
      status: 'pending',
    };
    this.merge(conversationId, [message]);
    return this.deliver(conversationId, message);
  }

  /** Manual retry of a message that was not sent, with the same `clientId`. */
  retry(conversationId: string, clientId: string): Promise<void> {
    const message = this.pendingOf(conversationId).find((p) => p.clientId === clientId);
    if (!message) return Promise.resolve();
    const again: PendingChatMessage = { ...message, status: 'pending' };
    this.merge(conversationId, [again]);
    return this.deliver(conversationId, again);
  }

  markRead(conversationId: string): void {
    const conversation = this.state.conversations.find((c) => c.id === conversationId);
    if (!conversation) return;
    const seq = (this.state.timelines[conversationId] ?? []).reduce(
      (max, entry) => Math.max(max, entry.seq ?? 0),
      conversation.lastSeq,
    );
    if (seq <= conversation.readSeq) return;
    this.readSeqs.set(conversationId, seq);
    this.gateway.markRead(conversationId, seq);
    this.patch({ conversations: this.withReadSeqs(this.state.conversations) });
  }

  notifyTyping(conversationId: string): void {
    this.gateway.notifyTyping(conversationId);
  }

  private apply(event: ChatEvent): void {
    switch (event.type) {
      case 'connection': {
        const backOnline = event.online && !this.state.online;
        this.patch({ online: event.online });
        if (backOnline) void this.resume();
        return;
      }
      case 'conversations':
        this.patch({ conversations: this.withReadSeqs(event.items) });
        this.readCaseNumbers(event.items);
        this.readRoster();
        this.readPreviews(event.items);
        return;
      case 'message':
        this.merge(event.conversationId, [event.message]);
        return;
      case 'receipt': {
        const { conversationId, account, kind, seq } = event;
        const current = this.state.receipts[conversationId] ?? [];
        const previous = current.find((r) => r.account === account && r.kind === kind);
        if (previous && previous.seq >= seq) return;
        const next = [...current.filter((r) => r !== previous), { account, kind, seq }];
        this.patch({ receipts: { ...this.state.receipts, [conversationId]: next } });
        return;
      }
      case 'typing':
        this.patch({
          typing: {
            ...this.state.typing,
            [event.conversationId]: { account: event.account, at: this.now().toISOString() },
          },
        });
    }
  }

  /** Back online: what is missing comes first (the open), only then what still has no answer. */
  private async resume(): Promise<void> {
    const id = this.state.openId;
    if (!id) return;
    // A failed open is tried again; if it fails again the messages stay pending until the next one.
    if (await this.opening) await this.resend(id);
    else await this.open(id).catch(() => undefined);
  }

  private async resend(conversationId: string): Promise<void> {
    const run = this.run;
    for (const { clientId } of this.pendingOf(conversationId)) {
      await this.sending.get(clientId);
      if (run !== this.run || !this.state.online) return;
      const [message] = pendingToResend(
        this.pendingOf(conversationId).filter((p) => p.clientId === clientId),
        this.state.timelines[conversationId] ?? [],
      );
      if (message) await this.deliver(conversationId, message);
    }
  }

  /** One publish at a time per `clientId`. */
  private deliver(conversationId: string, message: PendingChatMessage): Promise<void> {
    const running = this.sending.get(message.clientId);
    if (running) return running;
    const publishing = this.publish(conversationId, message).finally(() => this.sending.delete(message.clientId));
    this.sending.set(message.clientId, publishing);
    return publishing;
  }

  private async publish(conversationId: string, message: PendingChatMessage): Promise<void> {
    const run = this.run;
    const { account, sentAt, clientId, text } = message;
    try {
      const { seq } = await this.gateway.send(conversationId, clientId, text);
      if (run !== this.run) return;
      this.merge(conversationId, [{ seq, account, sentAt, clientId, text }]);
      this.setKeyUnavailable(conversationId, false);
    } catch (error) {
      if (run !== this.run || error instanceof ChatOfflineError) return;
      if (error instanceof ChatKeyUnavailableError) this.setKeyUnavailable(conversationId, true);
      // The history may have confirmed it meanwhile; then the merge drops this entry.
      this.merge(conversationId, [{ ...message, status: 'failed' }]);
    }
  }

  private setKeyUnavailable(conversationId: string, value: boolean): void {
    this.patch({ keyUnavailable: { ...this.state.keyUnavailable, [conversationId]: value } });
  }

  private readCaseNumbers(items: ChatConversation[]): void {
    const refs = [...new Set(items.flatMap((c) => (c.externalRef ? [c.externalRef] : [])))].filter(
      (ref) => !this.askedRefs.has(ref),
    );
    const run = this.run;
    for (let start = 0; start < refs.length; start += LABEL_BATCH) {
      const batch = refs.slice(start, start + LABEL_BATCH);
      batch.forEach((ref) => this.askedRefs.add(ref));
      this.caseLabels.read(batch).then(
        (labels) => {
          if (run !== this.run) return;
          const caseNumbers = { ...this.state.caseNumbers };
          const patientNames = { ...this.state.patientNames };
          for (const label of labels) {
            caseNumbers[label.ref] = label.caseNumber;
            const name = patientNameOf(label);
            if (name) patientNames[label.ref] = name;
          }
          this.patch({ caseNumbers, patientNames });
        },
        // Without the number the line shows the "case without number" text; the list stays.
        () => undefined,
      );
    }
  }

  private readPreviews(items: ChatConversation[]): void {
    const run = this.run;
    for (const { id, ready, lastSeq } of items) {
      const known = previewOf(this.state.timelines[id], this.state.previews[id])?.seq ?? 0;
      if (!ready || lastSeq <= known || id === this.state.openId || this.askedPeeks.get(id) === lastSeq) continue;
      this.askedPeeks.set(id, lastSeq);
      this.gateway.peek(id).then(
        (message) => {
          if (run === this.run && message) this.patch({ previews: { ...this.state.previews, [id]: message } });
        },
        // Asked again on the next list.
        () => {
          if (this.askedPeeks.get(id) === lastSeq) this.askedPeeks.delete(id);
        },
      );
    }
  }

  /** Asks who is who in the open conversation, once per set of participants until it is opened again. */
  private readRoster(): void {
    const conversation = this.state.conversations.find((c) => c.id === this.state.openId);
    if (!conversation?.externalRef) return;
    const { id, externalRef } = conversation;
    const participants = conversation.participants.map((p) => `${p.account}:${p.role}`).sort().join();
    if (this.askedRosters.get(id)?.participants === participants) return;
    const asked = { participants };
    this.askedRosters.set(id, asked);
    const run = this.run;
    const write = (roster: Roster | null) => {
      if (run !== this.run || this.askedRosters.get(id) !== asked) return;
      const rosters = { ...this.state.rosters };
      if (roster) rosters[id] = roster;
      else delete rosters[id];
      this.patch({ rosters });
    };
    // Without it the screen labels people by role; a name read before is not kept either.
    this.participants.read(id, externalRef).then(write, () => write(null));
  }

  /** A list read before the engine saw our mark must not bring the unread back. */
  private withReadSeqs(items: ChatConversation[]): ChatConversation[] {
    return items.map((c) => ({ ...c, readSeq: Math.max(c.readSeq, this.readSeqs.get(c.id) ?? 0) }));
  }

  private pendingOf(conversationId: string): PendingChatMessage[] {
    return (this.state.timelines[conversationId] ?? []).filter((e): e is PendingChatMessage => e.seq === null);
  }

  private merge(conversationId: string, entries: ChatTimelineEntry[]): void {
    const timeline = mergeBySeq(this.state.timelines[conversationId] ?? [], entries);
    this.patch({ timelines: { ...this.state.timelines, [conversationId]: timeline } });
  }

  private patch(partial: Partial<ChatState>): void {
    this.state = { ...this.state, ...partial };
    this.listeners.forEach((listener) => listener());
  }
}
