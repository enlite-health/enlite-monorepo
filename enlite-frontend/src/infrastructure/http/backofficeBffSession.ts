/**
 * Browser session on the backoffice-bff (spec 114). `POST {bff}/session` trades the Firebase ID token for the
 * HttpOnly cookie `__Host-enlite_session` (8h); from then on only the cookie counts — an `Authorization` header
 * is refused with 401. Every non-GET carries `x-enlite-bff: 1` (the BFF's CSRF guard, also on /session).
 * The ID token travels only in the body of `POST /session`; it is never stored here.
 */
const CSRF = { 'x-enlite-bff': '1' };

type Env = Record<string, string | undefined> | undefined;
type GetIdToken = () => Promise<string | null>;

/** Pure on purpose: vitest 1.4 does not let a test change the module's `import.meta.env`. */
export function resolveBackofficeBffUrl(env: Env): string {
  return env?.VITE_PRESCREENING_BFF_URL?.trim() || '';
}

/** The build's BFF base; empty = not configured (callers fail closed, no fetch). */
export function backofficeBffUrl(): string {
  return resolveBackofficeBffUrl((import.meta as unknown as { env: Env }).env);
}

// Bases with a session opened by this tab. Lost on reload: then the first call gets 401 and reopens.
const opened = new Set<string>();

async function openSession(base: string, getIdToken: GetIdToken): Promise<Response> {
  const idToken = await getIdToken();
  // no signed-in user: the body goes without idToken and the BFF is the one that says 401
  const res = await fetch(`${base}/session`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json', ...CSRF },
    body: JSON.stringify({ idToken: idToken ?? undefined }),
  });
  if (res.ok) opened.add(base);
  else opened.delete(base);
  return res;
}

function call(base: string, path: string, init: RequestInit): Promise<Response> {
  const csrf = (init.method ?? 'GET') === 'GET' ? {} : CSRF;
  return fetch(`${base}${path}`, {
    ...init,
    credentials: 'include',
    headers: { ...(init.headers as Record<string, string> | undefined), ...csrf },
  });
}

/**
 * Calls `{base}{path}` with the BFF session cookie: opens the session before the first call and, on 401
 * (expired or ended session), reopens it ONCE and repeats. A second 401 is returned to the caller.
 * The repeat is safe for POST: a 401 means the BFF did not forward the request.
 */
export async function bffFetch(base: string, path: string, init: RequestInit, getIdToken: GetIdToken): Promise<Response> {
  if (!opened.has(base)) {
    const session = await openSession(base, getIdToken);
    if (!session.ok) return session;
  }
  const res = await call(base, path, init);
  if (res.status !== 401) return res;
  const session = await openSession(base, getIdToken);
  return session.ok ? call(base, path, init) : session;
}

/** Ends the BFF session (clears the cookie). Never throws: the app's logout must go on even with the BFF down. */
export async function endBackofficeBffSession(base: string = backofficeBffUrl()): Promise<void> {
  opened.delete(base);
  if (!base) return;
  const ok = await fetch(`${base}/session`, { method: 'DELETE', credentials: 'include', headers: CSRF }).then(
    (r) => r.ok,
    () => false,
  );
  if (!ok) console.warn('[backofficeBffSession] logout: BFF session not ended');
}
