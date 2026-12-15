import { test, expect } from '@playwright/test';
import { cleanupPrescreeningFixtures } from './prescreeningCleanup';

function fakeApi(opts: { postStatus?: number; getStatus?: number } = {}) {
  const calls: string[] = [];
  const res = (s: number) => ({ status: () => s, json: async () => ({}) });
  return {
    calls,
    api: {
      get: async (u: string) => (calls.push(`GET ${u}`), res(opts.getStatus ?? 404)),
      post: async (u: string) => (calls.push(`POST ${u}`), res(opts.postStatus ?? 200)),
      delete: async (u: string) => (calls.push(`DELETE ${u}`), res(200)),
    },
  };
}

test.describe('cleanupPrescreeningFixtures', () => {
  test('apaga por id e relê vaga e worker (404)', async () => {
    const { api, calls } = fakeApi();
    await cleanupPrescreeningFixtures(api, { workerId: 'w1', vacancyId: 'v1' });
    expect(calls).toEqual([
      'POST /api/admin/test-fixtures/cleanup',
      'GET /api/admin/vacancies/v1',
      'GET /api/admin/workers/w1',
    ]);
  });

  test('worker ou vaga que sobra LANÇA', async () => {
    const { api } = fakeApi({ getStatus: 200 });
    await expect(cleanupPrescreeningFixtures(api, { workerId: 'w1', vacancyId: 'v1' })).rejects.toThrow(/LIMPEZA FALHOU/);
  });

  test('cleanup com HTTP 500 LANÇA', async () => {
    const { api } = fakeApi({ postStatus: 500 });
    await expect(cleanupPrescreeningFixtures(api, { vacancyId: 'v1' })).rejects.toThrow(/HTTP 500/);
  });

  test('sem ids não chama nada', async () => {
    const { api, calls } = fakeApi();
    await cleanupPrescreeningFixtures(api, {});
    expect(calls).toEqual([]);
  });
});
