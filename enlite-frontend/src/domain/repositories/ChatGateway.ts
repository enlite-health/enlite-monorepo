/** Port of the panel to the chat engine. Implemented in infrastructure; the use case only sees this. */
import type { ChatConversation, ChatMessage, ChatReceipt } from '../entities/Chat';

export interface ChatGateway {
  /** Signs in and follows the list. Resolves with the first list on screen. */
  start(): Promise<void>;
  /** Disconnects and drops keys and messages from memory. */
  stop(): void;
  subscribe(listener: (event: ChatEvent) => void): () => void;
  /** Leaves the previous conversation, if any. */
  open(conversationId: string): Promise<void>;
  /** Newest message of a conversation that is not open, for the list preview. It does not report it as received. */
  peek(conversationId: string): Promise<ChatMessage | null>;
  loadOlder(conversationId: string): Promise<{ hasMore: boolean }>;
  send(conversationId: string, clientId: string, text: string): Promise<{ seq: number }>;
  markRead(conversationId: string, seq: number): void;
  notifyTyping(conversationId: string): void;
}

export type ChatEvent =
  | { type: 'connection'; online: boolean }
  | { type: 'conversations'; items: ChatConversation[] }
  | { type: 'message'; conversationId: string; message: ChatMessage }
  | ({ type: 'receipt'; conversationId: string } & ChatReceipt)
  | { type: 'typing'; conversationId: string; account: string };

/** The engine refused the request. */
export class ChatRefusedError extends Error {
  override name = 'ChatRefusedError';
}

/** No answer: the request may or may not have arrived. */
export class ChatOfflineError extends Error {
  override name = 'ChatOfflineError';
}

export class ChatKeyUnavailableError extends Error {
  override name = 'ChatKeyUnavailableError';
}

export class ChatNotConfiguredError extends Error {
  override name = 'ChatNotConfiguredError';
}
