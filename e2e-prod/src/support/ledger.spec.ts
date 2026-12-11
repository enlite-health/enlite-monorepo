/**
 * ledger.spec.ts — o registro por execução (projeto `unit`, sem rede nem browser).
 */
import { test, expect } from '@playwright/test';
import { mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openLedger, recordCreated, readLedger, idsOf } from './ledger';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';

test.describe('ledger', () => {
  test.beforeEach(() => {
    delete process.env.E2E_LEDGER_DIR;
  });

  test('registra e lê por tipo, com dedupe de kind+id', () => {
    const dir = openLedger(mkdtempSync(join(tmpdir(), 'ledger-')));
    recordCreated('jobPosting', A);
    recordCreated('jobPosting', A);
    recordCreated('worker', B);
    const entries = readLedger(dir);
    expect(idsOf(entries, 'jobPosting')).toEqual([A]);
    expect(idsOf(entries, 'worker')).toEqual([B]);
    expect(idsOf(entries, 'patient')).toEqual([]);
  });

  test('escritas concorrentes não se perdem: 200 registros simultâneos, 200 lidos', async () => {
    const dir = openLedger(mkdtempSync(join(tmpdir(), 'ledger-')));
    const ids = Array.from({ length: 200 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`);
    await Promise.all(ids.map(async (id) => recordCreated('worker', id)));
    expect(new Set(idsOf(readLedger(dir), 'worker'))).toEqual(new Set(ids));
    expect(readdirSync(dir)).toHaveLength(200);
  });

  test('sem E2E_LEDGER_DIR LANÇA (criar sem registro é o furo que isto fecha)', () => {
    expect(() => recordCreated('worker', A)).toThrow(/E2E_LEDGER_DIR ausente/);
  });

  test('id que não é UUID LANÇA e nada é gravado', () => {
    const dir = openLedger(mkdtempSync(join(tmpdir(), 'ledger-')));
    expect(() => recordCreated('worker', undefined)).toThrow(/não é UUID/);
    expect(() => recordCreated('worker', 'undefined')).toThrow(/não é UUID/);
    expect(readdirSync(dir)).toHaveLength(0);
  });

  test('registro corrompido LANÇA em vez de virar "nada a apagar"', () => {
    const dir = openLedger(mkdtempSync(join(tmpdir(), 'ledger-')));
    writeFileSync(join(dir, 'x.json'), JSON.stringify({ kind: 'worker', id: 'nao-uuid' }));
    expect(() => readLedger(dir)).toThrow(/registro inválido/);
  });
});
