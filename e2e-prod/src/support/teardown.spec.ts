/**
 * teardown.spec.ts — o fecho da execução, com a API de prod SIMULADA (projeto `unit`).
 * O que se prova: apaga POR ID (nunca a faxina global), relê cada id, e LANÇA em toda
 * forma de sobra — status ruim, `remaining`, releitura 200, id fora do registro.
 */
import { test, expect } from '@playwright/test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openLedger, recordCreated } from './ledger';
import { teardownOrThrow, type TeardownApi } from './teardown';

const V1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const W1 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const P1 = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const STRAY_V = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const STRAY_W = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const STRAY_P = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
const START = Date.parse('2026-12-11T06:00:00Z');
const NEW = '2026-12-11T06:05:00Z';
const OLD = '2026-12-10T06:05:00Z';

interface World {
  jobs: Map<string, { is_test: boolean; created_at: string }>;
  workers: Map<string, { is_test: boolean; created_at: string }>;
  patients: Set<string>;
  /** pacientes fora do ledger que a lista de pacientes devolve */
  strayPatients: Map<string, { isTest: boolean; createdAt: string }>;
  calls: string[];
  cleanupStatus: number;
  patientDeleteStatus: number;
  /** ids que a rota "esquece" de apagar (simula FK/proteção) */
  stuck: Set<string>;
  listStatus: number;
}

function world(): World {
  return {
    jobs: new Map([[V1, { is_test: true, created_at: NEW }]]),
    workers: new Map([[W1, { is_test: true, created_at: NEW }]]),
    patients: new Set([P1]),
    strayPatients: new Map(),
    calls: [],
    cleanupStatus: 200,
    patientDeleteStatus: 200,
    stuck: new Set(),
    listStatus: 200,
  };
}

const res = (status: number, body: unknown = {}) => ({ status: () => status, json: async () => body });

function fakeApi(w: World): TeardownApi {
  return {
    async post(url, { data }) {
      w.calls.push(`POST ${url} ${JSON.stringify(data)}`);
      const ids = (data as { ids?: { jobPostings?: string[]; workers?: string[] } }).ids;
      if (w.cleanupStatus !== 200) return res(w.cleanupStatus);
      for (const id of ids?.jobPostings ?? []) if (!w.stuck.has(id)) w.jobs.delete(id);
      for (const id of ids?.workers ?? []) if (!w.stuck.has(id)) w.workers.delete(id);
      return res(200, {
        data: {
          remaining: {
            jobPostings: (ids?.jobPostings ?? []).filter((i) => w.jobs.has(i)),
            workers: (ids?.workers ?? []).filter((i) => w.workers.has(i)),
          },
        },
      });
    },
    async delete(url) {
      w.calls.push(`DELETE ${url}`);
      const id = url.split('/').pop()!;
      if (w.patientDeleteStatus === 200 || w.patientDeleteStatus === 404) {
        const had = w.patients.delete(id);
        return res(had ? 200 : 404);
      }
      return res(w.patientDeleteStatus);
    },
    async get(url) {
      w.calls.push(`GET ${url}`);
      const [path = '', qs = ''] = url.split('?');
      const id = path.split('/').pop()!;
      if (path === '/api/admin/vacancies') {
        if (w.listStatus !== 200) return res(w.listStatus);
        return res(200, { data: [...w.jobs.keys()].map((i) => ({ id: i })), qs });
      }
      if (path === '/api/admin/patients') {
        if (w.listStatus !== 200) return res(w.listStatus);
        const rows = [
          ...[...w.patients].map((i) => ({ id: i, isTest: true, createdAt: NEW })),
          ...[...w.strayPatients].map(([i, r]) => ({ id: i, ...r })),
        ].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)); // DESC, como a rota real
        return res(200, { data: rows });
      }
      if (path === '/api/admin/workers') {
        if (w.listStatus !== 200) return res(w.listStatus);
        return res(200, { data: [...w.workers].map(([i, r]) => ({ id: i, createdAt: r.created_at })) });
      }
      if (path.startsWith('/api/admin/vacancies/')) {
        const r = w.jobs.get(id);
        return r ? res(200, { data: { id, ...r } }) : res(404);
      }
      if (path.startsWith('/api/admin/workers/')) {
        const r = w.workers.get(id);
        return r ? res(200, { data: { id, isTest: r.is_test, createdAt: r.created_at } }) : res(404);
      }
      if (path.startsWith('/api/admin/patients/')) return w.patients.has(id) ? res(200, { data: { id } }) : res(404);
      return res(500);
    },
  };
}

function ledgerWith(entries: Array<['jobPosting' | 'worker' | 'patient', string]>): string {
  const dir = openLedger(mkdtempSync(join(tmpdir(), 'teardown-')));
  for (const [k, id] of entries) recordCreated(k, id);
  return dir;
}
const ALL: Array<['jobPosting' | 'worker' | 'patient', string]> = [['jobPosting', V1], ['worker', W1], ['patient', P1]];

test.describe('teardownOrThrow', () => {
  test('caminho feliz: apaga por id, relê 404 e NUNCA chama a faxina global', async () => {
    const w = world();
    await teardownOrThrow(fakeApi(w), ledgerWith(ALL), START);

    const cleanups = w.calls.filter((c) => c.startsWith('POST /api/admin/test-fixtures/cleanup'));
    expect(cleanups).toHaveLength(1);
    expect(cleanups[0]).toContain('"ids"');
    expect(cleanups[0]).toContain(V1);
    expect(cleanups[0]).toContain(W1);
    expect(w.calls).toContain(`DELETE /api/admin/patients/${P1}`);
    expect(w.calls).toContain(`GET /api/admin/vacancies/${V1}`); // releitura
    expect(w.jobs.size + w.workers.size + w.patients.size).toBe(0);
  });

  test('ledger vazio: não chama o cleanup (nada a apagar)', async () => {
    const w = world();
    w.jobs.clear();
    w.workers.clear();
    w.patients.clear();
    await teardownOrThrow(fakeApi(w), ledgerWith([]), START);
    expect(w.calls.some((c) => c.includes('test-fixtures/cleanup'))).toBe(false);
  });

  test('cleanup por id fora de 2xx → LANÇA com o status', async () => {
    const w = world();
    w.cleanupStatus = 500;
    await expect(teardownOrThrow(fakeApi(w), ledgerWith(ALL), START)).rejects.toThrow(/cleanup por id respondeu HTTP 500/);
  });

  test('SOBROU id (remaining do cleanup e releitura 200) → LANÇA listando o id', async () => {
    const w = world();
    w.stuck.add(W1);
    const err = await teardownOrThrow(fakeApi(w), ledgerWith(ALL), START).then(() => null, (e: Error) => e);
    expect(err?.message).toContain(`worker ${W1} ainda existe`);
    expect(err?.message).toContain(`worker ${W1} NÃO sumiu: releitura respondeu HTTP 200`);
    expect(err?.message).not.toContain(V1);
  });

  test('purga de paciente recusada (409) → LANÇA; 404 (já purgado pelo teste) é aceito', async () => {
    const w = world();
    w.patientDeleteStatus = 409;
    await expect(teardownOrThrow(fakeApi(w), ledgerWith(ALL), START)).rejects.toThrow(/DELETE patient .* HTTP 409/);

    const w2 = world();
    w2.patients.clear(); // o próprio teste já purgou
    await teardownOrThrow(fakeApi(w2), ledgerWith(ALL), START);
  });

  test('REDE DE SEGURANÇA: vaga is_test nascida na execução e fora do ledger → LANÇA com o id', async () => {
    const w = world();
    w.jobs.set(STRAY_V, { is_test: true, created_at: NEW });
    await expect(teardownOrThrow(fakeApi(w), ledgerWith(ALL), START)).rejects.toThrow(
      new RegExp(`jobPosting ${STRAY_V} is_test criado nesta execução e FORA do registro`),
    );
  });

  test('REDE DE SEGURANÇA: worker is_test novo fora do ledger → LANÇA; velho ou não-is_test NÃO acusa', async () => {
    const w = world();
    w.workers.set(STRAY_W, { is_test: true, created_at: NEW });
    await expect(teardownOrThrow(fakeApi(w), ledgerWith(ALL), START)).rejects.toThrow(
      new RegExp(`worker ${STRAY_W} is_test criado nesta execução`),
    );

    const quiet = world();
    quiet.jobs.set(STRAY_V, { is_test: true, created_at: OLD }); // fixture antiga (ex.: spec 114): não é desta execução
    quiet.workers.set(STRAY_W, { is_test: false, created_at: NEW }); // real criado no mesmo horário: não é is_test
    await teardownOrThrow(fakeApi(quiet), ledgerWith(ALL), START);
  });

  test('REDE DE SEGURANÇA: paciente is_test novo fora do ledger → LANÇA com o id; velho ou não-is_test NÃO acusa', async () => {
    const w = world();
    w.strayPatients.set(STRAY_P, { isTest: true, createdAt: NEW });
    await expect(teardownOrThrow(fakeApi(w), ledgerWith(ALL), START)).rejects.toThrow(
      new RegExp(`patient ${STRAY_P} is_test criado nesta execução e FORA do registro`),
    );

    const quiet = world();
    quiet.strayPatients.set(STRAY_P, { isTest: true, createdAt: OLD }); // resíduo de run antigo: é do sweeper, não desta execução
    quiet.strayPatients.set('99999999-9999-4999-8999-999999999999', { isTest: false, createdAt: NEW }); // paciente real
    await teardownOrThrow(fakeApi(quiet), ledgerWith(ALL), START);
  });

  test('lista da varredura fora do ar → LANÇA (rede de segurança que não confere não é verde)', async () => {
    const w = world();
    w.listStatus = 503;
    await expect(teardownOrThrow(fakeApi(w), ledgerWith(ALL), START)).rejects.toThrow(/varredura de .* HTTP 503/);
  });

  test('a mensagem de erro só carrega ids, tipos e status (sem corpo de resposta)', async () => {
    const w = world();
    w.stuck.add(V1);
    const err = await teardownOrThrow(fakeApi(w), ledgerWith(ALL), START).then(() => null, (e: Error) => e);
    expect(err?.message).toMatch(/^\[e2e-prod teardown\] \d+ pendência\(s\) em produção \(registrados: jobPosting=1 worker=1 patient=1\):/);
  });
});
