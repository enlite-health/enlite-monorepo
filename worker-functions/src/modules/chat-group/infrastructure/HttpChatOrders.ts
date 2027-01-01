/**
 * `ChatOrdersPort` over chat-service's service routes, with the Google ID token of the service account.
 * No `Idempotency-Key`: idempotency comes from 409 / 200 / 404, and a key would keep the old answer.
 * Errors carry a route label and a code, never an id: they end up in logs and in `domain_events.error`.
 */
import type { IdTokenHeaders } from '@modules/case/infrastructure/HttpPresenceReader';
import type { ChatOrdersPort, ConversationLinkPort, ListedParticipant } from '../application/ports/ChatGroupPorts';
import type { ParticipantRole } from '../domain/chatGroupRules';

const DEFAULT_TIMEOUT_MS = 5_000;

export interface HttpChatOrdersOpts {
  /** `CHAT_SERVICE_URL`: the base of the routes and the audience of the token. */
  baseUrl: string;
  idToken: IdTokenHeaders;
  timeoutMs?: number;
}

interface Answer {
  status: number;
  body: Record<string, unknown> | null;
}

export class HttpChatOrders implements ChatOrdersPort, ConversationLinkPort {
  private readonly base: string;

  constructor(private readonly opts: HttpChatOrdersOpts) {
    this.base = opts.baseUrl.replace(/\/+$/, '');
  }

  async createCaseGroup(externalRef: string): Promise<{ conversationId: string; alreadyExisted: boolean }> {
    const label = 'POST conversations';
    const answer = await this.call(label, 'POST', '/v1/conversations', { kind: 'case_providers', externalRef });
    const alreadyExisted = answer.status === 409 && answer.body?.code === 'CONVERSATION_EXISTS';
    if (!alreadyExisted) this.expectOk(label, answer);
    const conversationId = answer.body?.conversationId;
    if (typeof conversationId !== 'string') throw this.failure(label, 'invalid_response');
    return { conversationId, alreadyExisted };
  }

  async reopen(conversationId: string): Promise<void> {
    this.expectOk('POST reopen', await this.call('POST reopen', 'POST', `/v1/conversations/${conversationId}/reopen`));
  }

  async close(conversationId: string): Promise<void> {
    this.expectOk('POST close', await this.call('POST close', 'POST', `/v1/conversations/${conversationId}/close`));
  }

  async readLink(conversationId: string): Promise<{ externalRef: string | null } | null> {
    const label = 'GET conversation';
    const answer = await this.call(label, 'GET', `/v1/conversations/${conversationId}`);
    if (answer.status === 404 && answer.body?.code === 'CONVERSATION_NOT_FOUND') return null;
    this.expectOk(label, answer);
    const externalRef = answer.body?.externalRef;
    if (externalRef !== null && typeof externalRef !== 'string') throw this.failure(label, 'invalid_response');
    return { externalRef };
  }

  async listRefsOfPerson(personId: string): Promise<string[]> {
    const label = 'GET person conversations';
    const answer = await this.call(label, 'GET', `/v1/people/${personId}/conversations`);
    this.expectOk(label, answer);
    const rows: unknown = answer.body?.conversations;
    if (!Array.isArray(rows) || !rows.every((r) => r?.externalRef === null || typeof r?.externalRef === 'string')) {
      throw this.failure(label, 'invalid_response');
    }
    return rows.flatMap((r) => (r.externalRef === null ? [] : [r.externalRef as string]));
  }

  /** Suspends the person in the chat; also answers 200 for who never took part. */
  async revokePerson(personId: string): Promise<void> {
    this.expectOk('POST revoke', await this.call('POST revoke', 'POST', `/v1/people/${personId}/revoke`));
  }

  async listParticipants(conversationId: string): Promise<ListedParticipant[]> {
    const label = 'GET participants';
    const answer = await this.call(label, 'GET', `/v1/conversations/${conversationId}/participants`);
    this.expectOk(label, answer);
    const rows: unknown = answer.body;
    if (!Array.isArray(rows) || !rows.every((r) => typeof r?.participantRef === 'string' && typeof r?.role === 'string')) {
      throw this.failure(label, 'invalid_response');
    }
    return rows.map((r) => ({
      personId: r.participantRef as string,
      role: r.role as ParticipantRole,
      account: typeof r.account === 'string' ? r.account : null,
    }));
  }

  async addParticipant(conversationId: string, personId: string, role: ParticipantRole): Promise<void> {
    const label = 'PUT participant';
    this.expectOk(label, await this.call(label, 'PUT', `/v1/conversations/${conversationId}/participants/${personId}`, { role }));
  }

  async removeParticipant(conversationId: string, personId: string): Promise<void> {
    const label = 'DELETE participant';
    const answer = await this.call(label, 'DELETE', `/v1/conversations/${conversationId}/participants/${personId}`);
    if (answer.status === 404 && answer.body?.code === 'PARTICIPANT_NOT_FOUND') return;
    this.expectOk(label, answer);
  }

  private async call(label: string, method: string, path: string, body?: unknown): Promise<Answer> {
    const auth = await this.opts.idToken(this.base).catch(() => {
      throw this.failure(label, 'no_id_token');
    });
    const signal = AbortSignal.timeout(this.opts.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    try {
      const res = await fetch(`${this.base}${path}`, {
        method,
        headers: { ...auth, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal,
      });
      const text = await res.text();
      return { status: res.status, body: parseJson(text) };
    } catch {
      throw this.failure(label, signal.aborted ? 'timeout' : 'network');
    }
  }

  private expectOk(label: string, { status, body }: Answer): void {
    if (status >= 200 && status < 300) return;
    const code = typeof body?.code === 'string' ? ` ${body.code}` : '';
    throw this.failure(label, `http_${status}${code}`);
  }

  private failure(label: string, code: string): Error {
    return new Error(`chat-service ${label}: ${code}`);
  }
}

function parseJson(text: string): Record<string, unknown> | null {
  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    return null;
  }
}
