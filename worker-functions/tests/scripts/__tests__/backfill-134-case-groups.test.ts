/** Spec 134, F12-09: the backfill against a local fake chat-service (real `fetch`, 127.0.0.1 only) and a fake reader. No database. */
import { createServer, type Server } from 'http';
import type { AddressInfo } from 'net';
import { patientRefOf } from '../../../src/modules/case/domain/patientRef';
import type { ChatGroupReaderPort, SyncCandidatesPort } from '../../../src/modules/chat-group/application/ports/ChatGroupPorts';
import { runBackfill } from '../../../scripts/backfill-134-case-groups';

const PATIENTS = ['00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000a2'];

/** AR has both patients, each with one provider; one staff member; one provider has no login. */
const reader: ChatGroupReaderPort & SyncCandidatesPort = {
  listSyncCandidates: async (country) => (country === 'AR' ? PATIENTS : []),
  findPatient: async () => ({ status: 'ACTIVE', country: 'AR' }),
  readStatusHistory: async () => ['ACTIVE'],
  readAllocations: async () => [
    { uid: 'provider', status: 'ACTIVE', validTo: null },
    { uid: 'no-login', status: 'ACTIVE', validTo: null },
  ],
  readStaffUids: async () => ['staff'],
  findPersonId: async (uid) => (uid === 'no-login' ? null : `person-${uid}`),
};

describe('backfill-134-case-groups', () => {
  let server: Server;
  let url: string;
  let writes: string[];
  let requests: number;
  let brokenRef: string | null;
  const groups = new Map<string, Map<string, string>>();

  beforeAll(async () => {
    server = createServer((req, res) => {
      let raw = '';
      req.on('data', (chunk) => { raw += chunk; });
      req.on('end', () => {
        requests++;
        if (req.method !== 'GET') writes.push(req.method!);
        const body = raw ? JSON.parse(raw) : {};
        const [, , , id, , personId] = req.url!.split('/');
        const answer = (status: number, out: unknown = {}): void => {
          res.writeHead(status, { 'content-type': 'application/json' });
          res.end(JSON.stringify(out));
        };
        if (req.method === 'POST' && !id) {
          if (body.externalRef === brokenRef) return answer(500, { code: 'BOOM' });
          const existed = groups.has(body.externalRef);
          if (!existed) groups.set(body.externalRef, new Map());
          return answer(existed ? 409 : 201, { conversationId: body.externalRef, ...(existed ? { code: 'CONVERSATION_EXISTS' } : {}) });
        }
        const members = groups.get(id);
        if (req.method === 'GET') return answer(200, [...members!].map(([participantRef, role]) => ({ participantRef, role })));
        if (req.method === 'PUT') members!.set(personId, body.role);
        if (req.method === 'DELETE') members!.delete(personId);
        return answer(200);
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  beforeEach(() => {
    writes = [];
    requests = 0;
    brokenRef = null;
    groups.clear();
  });

  const run = async (...argv: string[]): Promise<{ code: number; out: string[] }> => {
    const out: string[] = [];
    const code = await runBackfill(argv, {
      reader,
      env: { CHAT_SERVICE_URL: url },
      idToken: async () => ({ Authorization: 'Bearer fake' }),
      print: (line) => out.push(line),
    });
    return { code, out };
  };

  it('without --apply nothing reaches chat-service and only counts are printed', async () => {
    const { code, out } = await run();

    expect(writes).toEqual([]);
    expect(requests).toBe(0);
    expect(code).toBe(0);
    expect(out.at(-1)).toBe(
      'dry-run: patients=2 groups_unknown_until_apply=2 added_at_most=4 removed=unknown_until_apply without_login=2 failures=0',
    );
  });

  it('--apply sends the orders, and a second --apply changes nothing', async () => {
    const first = await run('--apply');

    expect(writes.filter((m) => m === 'POST')).toHaveLength(2);
    expect(writes.filter((m) => m === 'PUT')).toHaveLength(4);
    expect(first.out.at(-1)).toBe('apply: patients=2 created=2 added=4 removed=0 without_login=2 failures=0');

    const second = await run('--apply');

    expect(second.code).toBe(0);
    expect(second.out.at(-1)).toBe('apply: patients=2 created=0 added=0 removed=0 without_login=2 failures=0');
  });

  it('a failure in one patient does not stop the next, and the exit code is not zero', async () => {
    brokenRef = patientRefOf(PATIENTS[0]);

    const { code, out } = await run('--apply', '--batch-size', '1');

    expect(code).toBe(1);
    expect(out).toContain(`failure patient=${PATIENTS[0]} reason=chat-service POST conversations: http_500 BOOM`);
    expect(out.at(-1)).toBe('apply: patients=2 created=1 added=2 removed=0 without_login=1 failures=1');
  });

  it('--country and --limit narrow the run', async () => {
    expect((await run('--country', 'BR')).out.at(-1)).toContain('patients=0 ');
    expect((await run('--limit', '1')).out.at(-1)).toContain('patients=1 ');
  });

  it.each([['--aply'], ['--limit'], ['--limit', '0'], ['--country', 'XX']])('refuses the bad flag %s', async (...argv) => {
    await expect(run('--apply', ...argv)).rejects.toThrow('usage');
    expect(requests).toBe(0);
  });

  it('--apply without CHAT_SERVICE_URL fails instead of reporting success', async () => {
    await expect(runBackfill(['--apply'], { reader, env: {}, print: () => {} })).rejects.toThrow('CHAT_SERVICE_URL');
  });
});
