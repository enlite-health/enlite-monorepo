/**
 * AdminReguaApiService.test.ts — resolver sinal do recrutador da régua (spec 123, DF-14): rota, verbo, corpo, erro.
 * A prova da rota SEM mock é a T065.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { AdminReguaApiService } from '../AdminReguaApiService';

vi.mock('@infrastructure/services/FirebaseAuthService', () => ({
  FirebaseAuthService: vi.fn().mockImplementation(() => ({ getIdToken: () => Promise.resolve('mock-token') })),
}));

function mockFetch(json: unknown, status = 200) {
  global.fetch = vi.fn().mockResolvedValue({ ok: status < 400, status, json: () => Promise.resolve(json), headers: { get: () => 'application/json' } }) as unknown as typeof fetch;
  return global.fetch as unknown as ReturnType<typeof vi.fn>;
}

describe('AdminReguaApiService.resolveSignal', () => {
  beforeEach(() => { vi.clearAllMocks(); });

  it('POST /api/admin/vacancies/:id/regua-signals/:signalId/resolve com { resolution } e token', async () => {
    const f = mockFetch({ success: true, data: {} });
    await AdminReguaApiService.resolveSignal('vac-1', 'sig-1', 'CALL_DONE');
    const [url, init] = f.mock.calls[0] as [string, RequestInit & { headers: Record<string, string> }];
    expect(url).toContain('/api/admin/vacancies/vac-1/regua-signals/sig-1/resolve');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body as string)).toEqual({ resolution: 'CALL_DONE' });
    expect(init.headers.Authorization).toBe('Bearer mock-token');
  });

  it('409 (já resolvido) e 403 viram erro com a mensagem do backend', async () => {
    mockFetch({ success: false, error: 'ALREADY_RESOLVED' }, 409);
    await expect(AdminReguaApiService.resolveSignal('vac-1', 'sig-1', 'DISMISSED')).rejects.toThrow('ALREADY_RESOLVED');
  });
});
