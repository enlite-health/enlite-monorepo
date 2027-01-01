/** Newest message of a conversation that is not open, and the decoding the live path shares with it. */
import type { EngineData, EngineTopic } from 'tinode-sdk';
import type { ChatMessage } from '@domain/entities/Chat';
import type { ChatCipher } from '../ChatCipher';

const PEEK_PAGE = 5;

export const bare = (user: string) => user.replace(/^usr/, '');

const encOf = (data: EngineData) => (data.content as { enc?: unknown } | undefined)?.enc;

/** A rotation notice is never a message. */
export const isRotationNotice = (data: EngineData) =>
  data.head?.['x-key-rotated'] !== undefined && typeof encOf(data) !== 'string';

export async function decode(
  cipher: ChatCipher,
  topicName: string,
  me: string,
  data: EngineData & { seq: number },
): Promise<ChatMessage> {
  // Our own publish is routed back without `from`.
  const account = bare(data.from ?? me);
  const enc = encOf(data);
  const version = data.head?.['x-key-version'];
  const clientId = data.head?.['x-client-id'];
  const text =
    typeof enc === 'string' && typeof version === 'number' ? await cipher.open(enc, topicName, account, version) : null;
  return {
    seq: data.seq,
    account,
    sentAt: new Date(data.ts ?? Date.now()).toISOString(),
    clientId: typeof clientId === 'string' ? clientId : null,
    text,
  };
}

/**
 * Subscribes, takes the newest data and leaves. `complete: false` = refused or dropped on the way.
 * The SDK reports `recv` on its own after any data, and nobody opened this conversation: `noteRecv` stays
 * muted on the topic until the adapter listens to it again.
 */
export async function readNewest(topic: EngineTopic, waiting: Set<() => void>) {
  const data: (EngineData & { seq: number })[] = [];
  topic.noteRecv = () => undefined;
  topic.onMeta = topic.onInfo = undefined;
  topic.onData = (item) => {
    if (item?.seq) data.push({ ...item, seq: item.seq });
  };
  const history = new Promise<void>((resolve) => {
    waiting.add(resolve);
    topic.onAllMessagesReceived = () => resolve();
  });
  const query = topic.startMetaQuery().withData(undefined, undefined, PEEK_PAGE).build();
  await topic.subscribe(query).catch(() => undefined);
  if (!topic.isSubscribed()) return { data, complete: false };
  await history;
  const complete = topic.isSubscribed();
  if (complete) await topic.leave().catch(() => undefined);
  return { data, complete };
}
