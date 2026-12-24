/**
 * shift-change-requests-log.e2e.test.ts @integration (spec 133, phase 7, W4)
 *
 * What the caregiver may have written never reaches the log. Real Express, controller, use cases and repository over the real database;
 * the process output (pino through `fs.writeSync`, stdout, stderr, console) is captured during each step.
 * The pool is a member of `app_runtime` with a country identity, so the same calls also prove RLS and grants.
 */
import { randomUUID } from 'crypto';
import express from 'express';
import fs from 'fs';
import { Pool } from 'pg';
import request from 'supertest';
import { occurrenceIdOf } from '../../src/modules/case/infrastructure/WorkerItineraryReader';
import { buildWorkerShiftChangeRequestController } from '../../src/modules/case/interfaces/controllers/buildWorkerShiftChangeRequestController';
import { withActorContext } from '../../src/shared/database/actorContext';
import { logger } from '../../src/shared/logging';
import { dropLoginRoles, ensureLoginRole, urlFor } from './helpers/loginRoles';
import { limparGuarda, semearGuarda, type Guarda } from './helpers/seedDailyReport092';
import { proximoDia } from './helpers/seedItinerarioB2';

const DATABASE_URL = process.env.DATABASE_URL || 'postgresql://enlite_admin:enlite_password@localhost:5432/enlite_e2e';
const TAG = `scrl${Date.now()}`;
const MARK = 'FREE-TEXT-MARK-133';
const LOGIN = 'e2e_scr_log_runtime';
const PASSWORD = 'e2e-synthetic';
const ROUTE = '/api/workers/me/shift-change-requests';
const count = (haystack: string, needle: string): number => haystack.split(needle).length - 1;

async function capture(fn: () => Promise<void>): Promise<string> {
  const out: string[] = [];
  const realWriteSync = fs.writeSync;
  const spies = [
    jest.spyOn(fs, 'writeSync').mockImplementation(((fd: number, data: unknown, ...rest: unknown[]) => {
      if (fd === 1 || fd === 2) out.push(String(data));
      return (realWriteSync as (...a: unknown[]) => number)(fd, data, ...rest);
    }) as never),
    ...[process.stdout, process.stderr].map((s) => jest.spyOn(s, 'write').mockImplementation(((d: unknown) => { out.push(String(d)); return true; }) as never)),
    ...(['log', 'info', 'warn', 'error'] as const).map((m) => jest.spyOn(console, m).mockImplementation(((...a: unknown[]) => { out.push(a.map(String).join(' ')); }) as never)),
  ];
  try {
    await fn();
  } finally {
    spies.forEach((s) => s.mockRestore());
  }
  return out.join('\n');
}

let admin: Pool;
let runtime: Pool;
let g: Guarda;
let occurrenceId: string;
let failure: Error | null = null;
const app = express();

const put = (id: string, over: Record<string, unknown> = {}) =>
  request(app).put(`${ROUTE}/${id}`).send({ occurrenceId, kind: 'CANCEL', deviceSubmittedAt: new Date().toISOString(), appVersion: '1.2.3', ...over });

beforeAll(async () => {
  admin = new Pool({ connectionString: DATABASE_URL, max: 2 });
  await ensureLoginRole(admin, LOGIN, PASSWORD, 'app_runtime');
  runtime = new Pool({ connectionString: urlFor(DATABASE_URL, LOGIN, PASSWORD), max: 2, options: '-c app.user_country=AR' });
  g = await semearGuarda(admin, TAG);
  occurrenceId = occurrenceIdOf(g.slotSegId, await proximoDia(admin, g.hoje, 1), g.workerId);

  const controller = buildWorkerShiftChangeRequestController((work) => (failure ? Promise.reject(failure) : withActorContext(runtime, work)));
  app.use(express.json());
  app.use((req, _res, next) => { (req as unknown as { user: { uid: string } }).user = { uid: g.authUid }; next(); });
  app.put(`${ROUTE}/:requestId`, (req, res) => void controller.put(req, res));
  app.get(ROUTE, (req, res) => void controller.list(req, res));
});
afterAll(async () => {
  await runtime.end();
  await limparGuarda(admin, TAG).catch(() => undefined); // the suite setup truncates the rest
  await dropLoginRoles(admin, [LOGIN]);
  await admin.end();
});

it('control: the capture sees the mark when it IS logged, and the service connects without superpowers', async () => {
  expect(count(await capture(async () => { logger.info({ msg: 'control', t: MARK }); }), MARK)).toBeGreaterThanOrEqual(1);
  const who = await runtime.query(`SELECT rolsuper OR rolbypassrls AS strong, row_security_active('patient_itinerary_worker_request') AS rls FROM pg_roles WHERE rolname = current_user`);
  expect(who.rows).toEqual([{ strong: false, rls: true }]);
});

it('accepted, resent, replaced, refused and invalid requests: the mark is never logged; the accepted id is', async () => {
  const id = randomUUID();
  const log = await capture(async () => {
    expect((await put(id)).status).toBe(201);
    expect((await put(id)).status).toBe(200);
    expect((await put(id, { kind: 'TIME' })).status).toBe(409);
    expect((await put(randomUUID(), { occurrenceId: randomUUID() })).status).toBe(422);
    expect((await put(randomUUID(), { comment: MARK })).status).toBe(400);
    expect((await put(randomUUID(), { appVersion: MARK })).status).toBe(400);
    expect((await put(randomUUID(), { [MARK]: null })).status).toBe(400);
    expect((await put(randomUUID(), { kind: 'OTHER' })).status).toBe(201);
    const list = await request(app).get(ROUTE);
    expect(list.body.items.map((i: { status: string }) => i.status).sort()).toEqual(['LAPSED', 'OPEN']);
  });
  expect(count(log, id)).toBeGreaterThanOrEqual(1);
  expect(count(log, 'shift_change_request_received')).toBe(3);
  expect(count(log, 'shift_change_request_refused')).toBe(2);
  expect(count(log, MARK)).toBe(0);
  for (const personal of [g.workerId, g.patientId, g.authUid]) expect(count(log, personal)).toBe(0);
});

it('a driver failure is a 500 on both routes, without the row the driver repeats in `detail`, and never an empty list', async () => {
  failure = Object.assign(new Error('synthetic driver failure'), { code: '23514', constraint: 'piwr_kind_check', detail: `Failing row contains (${MARK})` });
  const id = randomUUID();
  const log = await capture(async () => {
    for (const r of [await put(id), await request(app).get(ROUTE)]) expect([r.status, r.body]).toEqual([500, { success: false, error: 'Internal server error' }]);
  });
  failure = null;
  expect(count(log, id)).toBeGreaterThanOrEqual(1);
  expect(count(log, MARK)).toBe(0);
});
