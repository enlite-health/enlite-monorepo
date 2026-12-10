/**
 * backofficeBffSession — browser session on the backoffice-bff (spec 114).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { bffFetch, endBackofficeBffSession, resolveBackofficeBffUrl } from '../backofficeBffSession';

const BASE = 'http://localhost:8098';
const getIdToken = vi.fn();

function mockFetch(status = 204) {
  const fn = vi.fn().mockResolvedValue({ ok: status < 400, status, json: () => Promise.resolve({}) });
  global.fetch = fn as unknown as typeof fetch;
  return fn;
}

describe('backofficeBffSession', () => {
  beforeEach(() => {
    getIdToken.mockReset();
    getIdToken.mockResolvedValue('id-token-inventado');
  });

  it("resolveBackofficeBffUrl lê VITE_PRESCREENING_BFF_URL aparada e devolve '' quando ausente", () => {
    expect(resolveBackofficeBffUrl({ VITE_PRESCREENING_BFF_URL: ' http://x ' })).toBe('http://x');
    expect(resolveBackofficeBffUrl({ VITE_PRESCREENING_SERVICE_URL: 'http://antiga' })).toBe('');
    expect(resolveBackofficeBffUrl(undefined)).toBe('');
  });

  it('endBackofficeBffSession: DELETE /session com credentials e x-enlite-bff', async () => {
    const f = mockFetch();
    await endBackofficeBffSession(BASE);
    expect(f).toHaveBeenCalledTimes(1);
    const [url, init] = f.mock.calls[0];
    expect(url).toBe(`${BASE}/session`);
    expect(init.method).toBe('DELETE');
    expect(init.credentials).toBe('include');
    expect(init.headers['x-enlite-bff']).toBe('1');
  });

  it('endBackofficeBffSession sem base: não faz fetch', async () => {
    const f = mockFetch();
    await endBackofficeBffSession('');
    expect(f).not.toHaveBeenCalled();
  });

  it('endBackofficeBffSession com BFF fora do ar: não lança (o logout do app segue)', async () => {
    global.fetch = vi.fn().mockRejectedValue(new TypeError('Failed to fetch')) as unknown as typeof fetch;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await expect(endBackofficeBffSession(BASE)).resolves.toBeUndefined();
    warn.mockRestore();
  });

  it('depois de encerrar, a próxima chamada abre sessão nova', async () => {
    const f = mockFetch(200);
    await bffFetch(BASE, '/v1/x', { method: 'GET' }, getIdToken);
    await endBackofficeBffSession(BASE);
    await bffFetch(BASE, '/v1/x', { method: 'GET' }, getIdToken);
    expect(f.mock.calls.map(([u, i]) => `${i.method} ${u}`)).toEqual([
      `POST ${BASE}/session`, `GET ${BASE}/v1/x`, `DELETE ${BASE}/session`, `POST ${BASE}/session`, `GET ${BASE}/v1/x`,
    ]);
  });
});
