/** The chat-service adapter against a local fake HTTP server: real `fetch`, no network beyond 127.0.0.1. */
import { createServer, type Server, type IncomingHttpHeaders } from 'http';
import type { AddressInfo } from 'net';
import { HttpChatOrders } from '../HttpChatOrders';

interface Seen { method: string; url: string; headers: IncomingHttpHeaders; body: string }

describe('HttpChatOrders', () => {
  let server: Server;
  let baseUrl: string;
  let seen: Seen[];
  let reply: { status: number; body?: unknown; delayMs?: number };
  const audiences: string[] = [];

  const chat = (timeoutMs?: number): HttpChatOrders =>
    new HttpChatOrders({
      baseUrl: `${baseUrl}/`,
      timeoutMs,
      idToken: async (audience) => {
        audiences.push(audience);
        return { Authorization: 'Bearer fake-id-token' };
      },
    });

  beforeAll(async () => {
    server = createServer((req, res) => {
      let body = '';
      req.on('data', (chunk) => { body += chunk; });
      req.on('end', () => {
        seen.push({ method: req.method!, url: req.url!, headers: req.headers, body });
        const answer = reply;
        setTimeout(() => {
          res.writeHead(answer.status, { 'content-type': 'application/json' });
          res.end(answer.body === undefined ? '' : JSON.stringify(answer.body));
        }, answer.delayMs ?? 0);
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  beforeEach(() => {
    seen = [];
    audiences.length = 0;
  });

  it('the refs of a person: closed conversations included, unlinked ones dropped; a bad body rejects', async () => {
    reply = { status: 200, body: { conversations: [
      { conversationId: 'c1', kind: 'case_providers', externalRef: 'ref-1', state: 'open' },
      { conversationId: 'c2', kind: 'case_providers', externalRef: 'ref-2', state: 'closed' },
      { conversationId: 'c3', kind: 'direct', externalRef: null, state: 'open' },
    ] } };
    await expect(chat().listRefsOfPerson('p1')).resolves.toEqual(['ref-1', 'ref-2']);
    expect(seen[0]).toMatchObject({ method: 'GET', url: '/v1/people/p1/conversations' });

    for (const body of [{}, { conversations: [{ conversationId: 'c1' }] }]) {
      reply = { status: 200, body };
      await expect(chat().listRefsOfPerson('p1')).rejects.toThrow('chat-service GET person conversations: invalid_response');
    }
    reply = { status: 503, body: {} };
    await expect(chat().listRefsOfPerson('p1')).rejects.toThrow('chat-service GET person conversations: http_503');
  });

  it('201 creates the case group, with the ID token of the base URL and no Idempotency-Key', async () => {
    reply = { status: 201, body: { conversationId: 'c1' } };

    await expect(chat().createCaseGroup('ref-1')).resolves.toEqual({ conversationId: 'c1', alreadyExisted: false });

    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ method: 'POST', url: '/v1/conversations' });
    expect(JSON.parse(seen[0].body)).toEqual({ kind: 'case_providers', externalRef: 'ref-1' });
    expect(seen[0].headers.authorization).toBe('Bearer fake-id-token');
    expect(seen[0].headers['idempotency-key']).toBeUndefined();
    expect(audiences).toEqual([baseUrl]);
  });

  it('409 CONVERSATION_EXISTS is success and reuses the id of the body', async () => {
    reply = { status: 409, body: { code: 'CONVERSATION_EXISTS', conversationId: 'c-old' } };

    await expect(chat().createCaseGroup('ref-1')).resolves.toEqual({ conversationId: 'c-old', alreadyExisted: true });
  });

  it('any other 409 is a failure', async () => {
    reply = { status: 409, body: { code: 'PERSON_SUSPENDED' } };

    await expect(chat().addParticipant('c1', 'p1', 'member')).rejects.toThrow('http_409 PERSON_SUSPENDED');
  });

  it('close, reopen, add, remove and list hit the routes of the contract', async () => {
    reply = { status: 200, body: {} };
    await chat().close('c1');
    await chat().reopen('c1');
    await chat().addParticipant('c1', 'p1', 'staff');
    await chat().removeParticipant('c1', 'p1');

    expect(seen.map((s) => `${s.method} ${s.url} ${s.body}`)).toEqual([
      'POST /v1/conversations/c1/close ',
      'POST /v1/conversations/c1/reopen ',
      'PUT /v1/conversations/c1/participants/p1 {"role":"staff"}',
      'DELETE /v1/conversations/c1/participants/p1 ',
    ]);
    expect(seen.every((s) => s.headers['idempotency-key'] === undefined)).toBe(true);
  });

  it('lists participants as {personId, role, account}', async () => {
    reply = {
      status: 200,
      body: [{ participantRef: 'p1', role: 'member', account: 'usr1' }, { participantRef: 'p2', role: 'staff', account: null }, { participantRef: 'p3', role: 'staff' }],
    };

    await expect(chat().listParticipants('c1')).resolves.toEqual([
      { personId: 'p1', role: 'member', account: 'usr1' },
      { personId: 'p2', role: 'staff', account: null },
      // A chat-service that does not send the field yet.
      { personId: 'p3', role: 'staff', account: null },
    ]);
    expect(seen[0]).toMatchObject({ method: 'GET', url: '/v1/conversations/c1/participants' });
  });

  it('reads what a conversation is linked to; only CONVERSATION_NOT_FOUND is "no conversation"', async () => {
    reply = { status: 200, body: { kind: 'case_providers', externalRef: 'ref-1' } };
    await expect(chat().readLink('c1')).resolves.toEqual({ externalRef: 'ref-1' });
    expect(seen[0]).toMatchObject({ method: 'GET', url: '/v1/conversations/c1' });
    expect(seen[0].headers['idempotency-key']).toBeUndefined();

    reply = { status: 200, body: { kind: 'support_luz', externalRef: null } };
    await expect(chat().readLink('c1')).resolves.toEqual({ externalRef: null });

    reply = { status: 404, body: { code: 'CONVERSATION_NOT_FOUND' } };
    await expect(chat().readLink('c1')).resolves.toBeNull();

    // A chat-service without the route is a failure, not a missing conversation.
    reply = { status: 404 };
    await expect(chat().readLink('c1')).rejects.toThrow('chat-service GET conversation: http_404');

    reply = { status: 200, body: { kind: 'case_providers' } };
    await expect(chat().readLink('c1')).rejects.toThrow('invalid_response');
  });

  it('a list outside the contract is a failure, never an empty group', async () => {
    reply = { status: 200, body: { participants: [] } };

    await expect(chat().listParticipants('c1')).rejects.toThrow('invalid_response');
  });

  it('removing someone who never took part is success; another 404 is not', async () => {
    reply = { status: 404, body: { code: 'PARTICIPANT_NOT_FOUND' } };
    await expect(chat().removeParticipant('c1', 'p1')).resolves.toBeUndefined();

    reply = { status: 404, body: { code: 'CONVERSATION_NOT_FOUND' } };
    await expect(chat().removeParticipant('c1', 'p1')).rejects.toThrow('http_404 CONVERSATION_NOT_FOUND');
  });

  it('5xx rejects, and the error carries no person id', async () => {
    reply = { status: 503 };

    const error = await chat().addParticipant('c1', 'person-secret', 'member').then(() => null, (e: Error) => e);

    expect(error?.message).toBe('chat-service PUT participant: http_503');
  });

  it('revoke: POST on the person, no body; anything but 2xx rejects without the id', async () => {
    reply = { status: 200, body: { personId: 'person-secret' } };
    await expect(chat().revokePerson('person-secret')).resolves.toBeUndefined();
    expect(seen[0]).toMatchObject({ method: 'POST', url: '/v1/people/person-secret/revoke', body: '' });

    reply = { status: 503 };
    await expect(chat().revokePerson('person-secret')).rejects.toThrow(/^chat-service POST revoke: http_503$/);
  });

  it('a slow answer is a timeout failure', async () => {
    reply = { status: 200, body: [], delayMs: 500 };

    await expect(chat(50).listParticipants('c1')).rejects.toThrow('chat-service GET participants: timeout');
  });
});
