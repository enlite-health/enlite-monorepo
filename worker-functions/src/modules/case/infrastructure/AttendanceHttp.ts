import { PresenceUnavailableError } from '../application/ports/PresenceReaderPort';
import { attendanceAuth, type HttpPresenceReaderOpts, type IdTokenHeaders } from './HttpPresenceReader';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (v: unknown): v is string => typeof v === 'string' && UUID.test(v);

/** A tela de quem decide aguenta mais que o lookup do informe (2 s), menos que o job (10 s). */
const DEFAULT_TIMEOUT_MS = 5_000;

/** Como o gateway trata a resposta de erro do attendance: quais status passam à tela e que erro de negócio nasce deles. */
export interface UpstreamPolicy {
  readonly statuses: readonly number[];
  readonly errorClass: new (...args: never[]) => Error;
  readonly build: (res: Response) => Promise<Error>;
}

/**
 * Chamada JSON ao attendance, comum aos gateways da fila e do tempo: mesma auth, mesmo timeout, mesmo corte.
 * Status em `policy.statuses` → erro de negócio (`policy.build`); outro não-2xx, rede, timeout → `PresenceUnavailableError` com código curto. Nunca loga corpo nem token.
 */
export async function callAttendance(
  opts: HttpPresenceReaderOpts,
  idToken: IdTokenHeaders,
  policy: UpstreamPolicy,
  method: 'GET' | 'POST',
  pathAndQuery: string,
  json?: Record<string, unknown>,
): Promise<unknown> {
  const base = opts.baseUrl?.replace(/\/+$/, '');
  if (!base) throw new PresenceUnavailableError('sem_url');
  const auth = await attendanceAuth(opts, idToken, base);

  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), opts.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  try {
    const res = await (opts.fetchImpl ?? fetch)(`${base}${pathAndQuery}`, {
      method,
      headers: { ...(json ? { 'content-type': 'application/json' } : {}), ...auth },
      ...(json ? { body: JSON.stringify(json) } : {}),
      signal: ctl.signal,
    });
    if (policy.statuses.includes(res.status)) throw await policy.build(res);
    if (!res.ok) throw new PresenceUnavailableError(`http_${res.status}`);
    return await res.json();
  } catch (err) {
    if (err instanceof PresenceUnavailableError || err instanceof policy.errorClass) throw err;
    throw new PresenceUnavailableError(ctl.signal.aborted ? 'timeout' : 'rede');
  } finally {
    clearTimeout(timer);
  }
}
