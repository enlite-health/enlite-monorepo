/** HTTP edge of the chat stack (`chatStack134.sh`), shared by the spec 134 e2e tests. */
import { readFileSync } from 'fs';
import { createServer, request, type Server } from 'http';
import * as path from 'path';

export interface Answer { status: number; body: any }

export async function call(url: string, method: string, headers: Record<string, string>, body?: unknown): Promise<Answer> {
  const res = await fetch(url, {
    method,
    headers: { ...headers, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

const EMULATOR = 'http://127.0.0.1:9199/identitytoolkit.googleapis.com/v1';

/** An account on the Auth emulator the stack trusts; the returned function signs it in and answers an ID token. */
export async function createStackAccount(
  stackDir: string,
  account: { localId: string; email: string; password: string },
  claims?: Record<string, string>,
): Promise<() => Promise<string>> {
  const project = /^FIREBASE_PROJECT_ID=(.+)$/m.exec(readFileSync(path.join(stackDir, 'chat134-f1', 'env'), 'utf8'))![1].trim();
  const accounts = `${EMULATOR}/projects/${project}/accounts`;
  const emulator = async (url: string, headers: Record<string, string>, body: unknown): Promise<any> => {
    const answer = await call(url, 'POST', headers, body);
    if (answer.status !== 200) throw new Error(`emulator ${new URL(url).pathname} status ${answer.status}`);
    return answer.body;
  };
  const owner = { authorization: 'Bearer owner' };
  await emulator(`${accounts}?key=local`, owner, account);
  if (claims) await emulator(`${accounts}:update?key=local`, owner, { localId: account.localId, customAttributes: JSON.stringify(claims) });
  const { email, password } = account;
  return async () => (await emulator(`${EMULATOR}/accounts:signInWithPassword?key=local`, {}, { email, password, returnSecureToken: true })).idToken;
}

interface ProxyTargets { apiUrl: string; chatUrl: string; internalSecret: string; caller: string }

/** chat-service → worker-functions (`/v1/persons/*`) and worker-functions → chat-service (the rest). */
export function startProxy({ apiUrl, chatUrl, internalSecret, caller }: ProxyTargets): Promise<Server> {
  const server = createServer((req, res) => {
    const toWorkerFunctions = req.url!.startsWith('/v1/persons/');
    const target = new URL(toWorkerFunctions ? apiUrl : chatUrl);
    const { authorization: _fake, host: _host, ...headers } = req.headers;
    const extra = toWorkerFunctions ? { 'x-internal-secret': internalSecret } : { authorization: `Bearer ${caller}` };
    const forward = request(
      { hostname: target.hostname, port: target.port, path: req.url, method: req.method, headers: { ...headers, ...extra } },
      (answer) => {
        res.writeHead(answer.statusCode!, answer.headers);
        answer.pipe(res);
      },
    );
    forward.on('error', () => res.destroy()); // the other side is down
    req.pipe(forward);
  });
  return new Promise((resolve) => server.listen(5180, '127.0.0.1', () => resolve(server)));
}
