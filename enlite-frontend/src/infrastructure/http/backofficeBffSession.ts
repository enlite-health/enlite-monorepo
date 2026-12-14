/**
 * Browser session on the backoffice-bff (spec 114). `POST {bff}/session` trades the Firebase ID token for the
 * HttpOnly cookie `__Host-enlite_session` (8h); from then on only the cookie counts — an `Authorization` header
 * is refused with 401. Every non-GET carries `x-enlite-bff: 1` (the BFF's CSRF guard, also on /session).
 * The ID token travels only in the body of `POST /session`; it is never stored here (only the uid is kept).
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

// Owner (uid) of the session this tab opened on each base. Lost on reload: then the first call gets 401 and
// reopens. Keyed by uid so that another user signing in on the same tab never rides the previous user's cookie.
const opened = new Map<string, string>();

/** uid (`sub`) of a Firebase ID token, '' if unreadable. Only tells users apart; the BFF is who verifies. */
function uidOf(idToken: string | null): string {
  try {
    const payload = (idToken ?? '').split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    return String((JSON.parse(atob(payload)) as { sub?: unknown }).sub ?? '');
  } catch {
    return '';
  }
}

async function openSession(base: string, idToken: string | null): Promise<Response> {
  // no signed-in user: the body goes without idToken and the BFF is the one that says 401
  const res = await fetch(`${base}/session`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json', ...CSRF },
    body: JSON.stringify({ idToken: idToken ?? undefined }),
  });
  if (res.ok) opened.set(base, uidOf(idToken));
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
  const idToken = await getIdToken();
  const uid = uidOf(idToken);
  // unreadable uid ('') never counts as "same user": the session is reopened
  if (!uid || opened.get(base) !== uid) {
    const session = await openSession(base, idToken);
    if (!session.ok) return session;
  }
  const res = await call(base, path, init);
  if (res.status !== 401) return res;
  const session = await openSession(base, idToken);
  return session.ok ? call(base, path, init) : session;
}

/** Ends the BFF session (clears the cookie). Never throws: the app's logout must go on even with the BFF down. */
export async function endBackofficeBffSession(base: string = backofficeBffUrl()): Promise<void> {
  opened.delete(base);
  if (!base) return;
  // timeout: a hanging BFF must not hold the app's logout
  const ok = await fetch(`${base}/session`, {
    method: 'DELETE',
    credentials: 'include',
    headers: CSRF,
    signal: AbortSignal.timeout(3000),
  }).then(
    (r) => r.ok,
    () => false,
  );
  if (!ok) console.warn('[backofficeBffSession] logout: BFF session not ended');
}
