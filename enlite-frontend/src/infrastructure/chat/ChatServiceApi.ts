/** Directory and keys of the person's conversations (chat service, `/v1/me/*`). Contract: the service README. */
import { ChatKeyUnavailableError, ChatOfflineError, ChatRefusedError } from '@domain/repositories/ChatGateway';
import type { ChatConversationKind, ChatParticipant } from '@domain/entities/Chat';

export interface DirectoryEntry {
  id: string;
  topicId: string | null;
  kind: ChatConversationKind;
  state: 'open' | 'closed';
  canWrite: boolean;
  externalRef: string | null;
  participants: ChatParticipant[];
}

export interface ConversationKeys {
  currentVersion: number;
  keys: { version: number; key: string }[];
}

export class ChatServiceApi {
  constructor(
    private readonly baseUrl: string,
    private readonly getToken: () => Promise<string | null>,
  ) {}

  /** 403 = no access (`ChatRefusedError`); any other failure is worth a retry. */
  async conversations(): Promise<DirectoryEntry[]> {
    const response = await this.get('/v1/me/conversations');
    if (response.status === 403) throw new ChatRefusedError('directory refused');
    if (!response.ok) throw new ChatOfflineError(`directory HTTP ${response.status}`);
    return ((await response.json()) as { conversations: DirectoryEntry[] }).conversations;
  }

  async keys(conversationId: string): Promise<ConversationKeys> {
    const response = await this.get(`/v1/me/conversations/${encodeURIComponent(conversationId)}/key`);
    if (response.status === 403 || response.status === 503) throw new ChatKeyUnavailableError(`key HTTP ${response.status}`);
    if (!response.ok) throw new ChatOfflineError(`key HTTP ${response.status}`);
    return (await response.json()) as ConversationKeys;
  }

  private async get(path: string): Promise<Response> {
    const token = await this.getToken();
    if (!token) throw new ChatRefusedError('not signed in');
    try {
      return await fetch(`${this.baseUrl.replace(/\/$/, '')}${path}`, { headers: { Authorization: `Bearer ${token}` } });
    } catch {
      throw new ChatOfflineError('chat service unreachable');
    }
  }
}
