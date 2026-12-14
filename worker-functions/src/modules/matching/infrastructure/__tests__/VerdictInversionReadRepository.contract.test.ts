/**
 * Contrato de listVerdictInversions (spec 116, T309): o predicado de "humano" é o MESMO decisor de autoria do resto do
 * monólito (actorSourceSql, F30), nunca "preenchido", e `changed_by` cru não sai da consulta. O banco real prova o
 * predicado no CA-7 (tests/e2e/verdict-inversions.integration.test.ts). Fixture inventada.
 */
const mockResolve = jest.fn();
jest.mock('@shared/database/resolveCanonicalWorkerId', () => ({ resolveCanonicalWorkerId: (...a: unknown[]) => mockResolve(...a) }));

import { actorSourceFromChangedBy, actorSourceSql } from '@shared/audit/actorSource';
import { HUMAN_MOVE_AFTER_RECEIPT_SQL, VERDICT_CARD_OUTCOMES, listVerdictInversions } from '../VerdictInversionReadRepository';

const J = 'jjjjjjjj-0000-0000-0000-000000000001';
const rec = (session_id: string, worker_id: string, verdict: string, received_at = '2026-12-01 10:00:00+00') =>
  ({ session_id, worker_id, job_posting_id: J, verdict, received_at });
const move = (session_id: string, worker_id: string, old_value: string | null, new_value: string) =>
  ({ session_id, worker_id, job_posting_id: J, stage_change_id: `sc-${session_id}`, old_value, new_value, origem: 'admin_panel', reason_category: null, inverted_at: new Date('2026-12-02T10:00:00Z') });

function fakeDb(receipts: unknown[], moves: unknown[]) {
  const query = jest.fn()
    .mockResolvedValueOnce({ rows: receipts })
    .mockResolvedValueOnce({ rows: moves });
  return { query } as unknown as import('pg').Pool & { query: jest.Mock };
}

describe('listVerdictInversions: contrato', () => {
  beforeEach(() => { mockResolve.mockReset(); mockResolve.mockImplementation(async (_db: unknown, w: string) => w); });

  it('o predicado usa actorSourceSql(h.changed_by) = admin_panel e nunca IS NOT NULL', () => {
    expect(HUMAN_MOVE_AFTER_RECEIPT_SQL).toContain(`${actorSourceSql('h.changed_by')} = 'admin_panel'`);
    expect(HUMAN_MOVE_AFTER_RECEIPT_SQL).not.toMatch(/changed_by\s+IS\s+NOT\s+NULL/i);
  });

  it('changed_by cru não sai: fora do actorSourceSql a palavra changed_by não aparece', () => {
    const semDecisor = HUMAN_MOVE_AFTER_RECEIPT_SQL.split(actorSourceSql('h.changed_by')).join('');
    expect(semDecisor).not.toContain('changed_by');
  });

  it('o decisor TypeScript e só staff: vira admin_panel; luz, worker_self, system, vazio e NULL não', () => {
    expect(actorSourceFromChangedBy('staff:x')).toBe('admin_panel');
    for (const v of ['luz:x', 'worker_self:x', 'system:x', '', null]) expect(actorSourceFromChangedBy(v)).not.toBe('admin_panel');
  });

  it('só os card_outcome que moveram ou mantiveram; SKIPPED_* fora', () => {
    expect([...VERDICT_CARD_OUTCOMES]).toEqual(['CARD_MOVED', 'CARD_SAME_STAGE', 'CARD_KEPT_HIGHER_STAGE']);
  });

  it('NOT_QUALIFIED que sai de REJECTED e QUALIFIED que entra em REJECTED são inversões; o resto, não', async () => {
    const db = fakeDb(
      [rec('s1', 'w1', 'NOT_QUALIFIED'), rec('s2', 'w2', 'QUALIFIED'), rec('s3', 'w3', 'NOT_QUALIFIED'), rec('s4', 'w4', 'QUALIFIED'), rec('s5', 'w5', 'IN_DOUBT')],
      [move('s1', 'w1', 'REJECTED', 'PRE_INTERVIEW'), move('s2', 'w2', 'PRE_INTERVIEW', 'REJECTED'), move('s3', 'w3', 'PRE_INTERVIEW', 'REJECTED'), move('s4', 'w4', 'REJECTED', 'PRE_INTERVIEW')],
    );
    const out = await listVerdictInversions(db);
    expect(out.map((o) => o.session_id)).toEqual(['s1', 's2']);
  });

  it('2 sessões no par: vale a mais recente; worker que não resolve fica fora', async () => {
    mockResolve.mockImplementation(async (_db: unknown, w: string) => (w === 'wx' ? null : w === 'w-fundido' ? 'w1' : w));
    const db = fakeDb(
      [rec('velha', 'w1', 'QUALIFIED'), rec('nova', 'w-fundido', 'NOT_QUALIFIED'), rec('orfa', 'wx', 'QUALIFIED')],
      [move('nova', 'w1', 'REJECTED', 'PRE_INTERVIEW')],
    );
    const out = await listVerdictInversions(db);
    const sent = (db.query as jest.Mock).mock.calls[1][1] as string[][];
    expect(sent[0]).toEqual(['nova']);
    expect(out.map((o) => [o.session_id, o.worker_id, o.engine_verdict])).toEqual([['nova', 'w1', 'NOT_QUALIFIED']]);
  });
});
