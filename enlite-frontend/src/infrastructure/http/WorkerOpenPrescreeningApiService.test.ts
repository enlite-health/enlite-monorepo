import { describe, it, expect, vi, beforeEach } from 'vitest';
import { WorkerOpenPrescreeningApiService } from './WorkerOpenPrescreeningApiService';

vi.mock('@infrastructure/services/FirebaseAuthService', () => ({
  FirebaseAuthService: class { getIdToken = async () => 'tok'; },
}));

const reply = (status: number, body: unknown) => vi.spyOn(globalThis, 'fetch').mockResolvedValue({ ok: status < 300, status, json: async () => body } as Response);

beforeEach(() => { vi.restoreAllMocks(); });

describe('WorkerOpenPrescreeningApiService', () => {
  it('GET /api/workers/me/prescreening/open com o token; devolve o id ou null', async () => {
    const spy = reply(200, { jobPostingId: 'job-1' });
    await expect(WorkerOpenPrescreeningApiService.getOpenJobPostingId()).resolves.toBe('job-1');
    expect(String(spy.mock.calls[0][0])).toContain('/api/workers/me/prescreening/open');
    expect((spy.mock.calls[0][1] as RequestInit).headers).toMatchObject({ Authorization: 'Bearer tok' });
    reply(200, { jobPostingId: null });
    await expect(WorkerOpenPrescreeningApiService.getOpenJobPostingId()).resolves.toBeNull();
  });
  it('HTTP de erro e corpo de outra forma (stub {success,data}) viram erro', async () => {
    reply(500, {});
    await expect(WorkerOpenPrescreeningApiService.getOpenJobPostingId()).rejects.toThrow('HTTP_500');
    reply(200, { success: true, data: {} });
    await expect(WorkerOpenPrescreeningApiService.getOpenJobPostingId()).rejects.toThrow('BAD_BODY');
  });
});
