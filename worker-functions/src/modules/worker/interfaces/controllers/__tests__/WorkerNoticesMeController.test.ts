const info = jest.fn();
const reportError = jest.fn();
jest.mock('@shared/logging', () => ({ ...jest.requireActual('@shared/logging'), logger: { info: (...a: unknown[]) => info(...a) }, reportError: (...a: unknown[]) => reportError(...a) }));

import type { Request, Response } from 'express';
import { WorkerNoticesMeController } from '../WorkerNoticesMeController';

const ID = '7f1c2a3b-0000-4000-8000-000000000001';
const AT = '2026-12-23T12:00:00.123Z';
const item = { id: ID, kind: 'SHIFT_CHANGED' as const, occurred_at: AT, read: false, shift: { patient_first_name: 'Synthetic', weekday: 1, on_date: null, times: [] } };
const response = () => {
  const res = { status: jest.fn(), json: jest.fn(), end: jest.fn() };
  res.status.mockReturnValue(res);
  return res as typeof res & Response;
};
const request = (over: object = {}) => ({ user: { uid: 'uid-1' }, query: {}, params: {}, body: {}, ...over }) as unknown as Request;

beforeEach(() => { info.mockClear(); reportError.mockClear(); });

it('logs the id of the notice and counts, never the content', async () => {
  const c = new WorkerNoticesMeController({ execute: jest.fn().mockResolvedValue([item]) }, { one: jest.fn().mockResolvedValue(1), many: jest.fn().mockResolvedValue(1) });
  await c.list(request(), response());
  expect(info).not.toHaveBeenCalled();
  await c.readOne(request({ params: { noticeId: ID }, body: { occurred_at: AT } }), response());
  await c.readMany(request({ body: { items: [{ id: ID, occurred_at: AT }] } }), response());
  expect(info.mock.calls).toEqual([[{ msg: 'worker_notice_read', noticeId: ID, marked: 1 }], [{ msg: 'worker_notices_read', sent: 1, marked: 1 }]]);
});

it('a failure is a 500 without its text, in the answer and in the report', async () => {
  const failure = Object.assign(new Error('null value'), { detail: 'Failing row contains (Synthetic)' });
  const res = response();
  await new WorkerNoticesMeController({ execute: jest.fn().mockRejectedValue(failure) }, { one: jest.fn(), many: jest.fn() }).list(request(), res);
  expect(res.status).toHaveBeenCalledWith(500);
  expect(res.json).toHaveBeenCalledWith({ success: false, error: 'Internal server error' });
  const [reported, context] = reportError.mock.calls[0];
  expect(JSON.stringify({ ...reported, context })).not.toContain('Synthetic');
});
