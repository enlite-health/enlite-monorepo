import type { Pool } from 'pg';
import { TalentumPrescreeningRepository } from '../../../infrastructure/TalentumPrescreeningRepository';
import { ProcessPrescreeningServiceEvent } from '../ProcessPrescreeningServiceEvent';
import type { PrescreeningServiceEvent } from '../../../domain/prescreeningEventContract';

const ID = (n: number) => `22222222-2222-4222-8222-2222222222${String(n).padStart(2, '0')}`;
const SESSION = ID(2), WORKER = ID(3), JOB = ID(4);
const STATUS_RANK: Record<string, number> = { INITIATED: 0, IN_PROGRESS: 1, COMPLETED: 2, ANALYZED: 3, PENDING: 3, EXPIRED: 4, QUALIFIED: 5, NOT_QUALIFIED: 5, IN_DOUBT: 5 };
const STAGE_RANK: Record<string, number> = { PRE_SCREENING: 1, IN_PROGRESS: 2, COMPLETED: 3, IN_DOUBT: 4, QUALIFIED: 5, REJECTED: 7, SELECTED: 8 };

interface World {
  log: string[];
  receipts: Array<Record<string, any>>;
  wja: { stage: string; score: number } | null;
  wjaWrites: string[];
  encuadreCalls: Array<{ sql: string; params: unknown[] }>;
  domainEvents: string[];
  lastActor: string | null | undefined; // undefined = sem trilha
}

function makeClient(w: World) {
  const query = async (sql: string, params: any[] = []): Promise<{ rows: any[]; rowCount: number }> => {
    const s = sql.replace(/\s+/g, ' ').trim();
    const ok = (rows: any[] = []) => ({ rows, rowCount: rows.length });
    if (s === 'BEGIN' || s === 'COMMIT' || s === 'ROLLBACK') { w.log.push(s); return ok(); }
    if (s.includes("set_config('app.current_uid'")) { w.log.push(`UID:${params[0]}`); return ok(); }
    if (s.includes("set_config('app.change_source'")) { w.log.push(`SRC:${params[0]}`); return ok(); }
    if (s.includes("set_config('app.move_reason'")) { w.log.push(`REASON:${params[0]}`); return ok(); }
    if (/^(SAVEPOINT|RELEASE|ROLLBACK TO)/.test(s) || s.includes('set_config') || s.includes('current_setting')) return ok();
    if (s.includes('pg_advisory_xact_lock')) return ok();
    if (s.includes('FROM prescreening_event_receipt WHERE event_id')) return ok(w.receipts.filter((r) => r.event_id === params[0]).map(() => ({ x: 1 })));
    if (s.includes('FROM prescreening_event_receipt WHERE session_id')) {
      return ok(w.receipts.filter((r) => r.session_id === params[0]).map((r) => ({ event_type: r.event_type, verdict: r.verdict, occurred_at: r.occurred_at })));
    }
    if (s.includes('talentum_status_precedence')) return ok((params[0] as string[]).map((st) => ({ status: st, rank: STATUS_RANK[st] ?? -1 })));
    if (s.startsWith('INSERT INTO prescreening_event_receipt')) {
      if (w.receipts.some((r) => r.event_id === params[0])) return ok();
      w.receipts.push({ event_id: params[0], session_id: params[1], event_type: params[4], verdict: params[5], occurred_at: params[8], card_outcome: params[9] });
      return { rows: [], rowCount: 1 };
    }
    if (s.includes('WITH RECURSIVE chain')) return ok([{ id: params[0], depth: 0, merged_into_id: null }]);
    if (s.includes('FROM job_postings WHERE id')) return ok([{ status: 'ACTIVE' }]);
    if (s.startsWith('SELECT h.changed_by')) return w.lastActor === undefined ? ok() : ok([{ changed_by: w.lastActor }]);
    if (s.startsWith('SELECT h.old_value')) return ok();
    if (s.startsWith('SELECT 1 FROM domain_events')) return ok();
    if (s.includes('funnel_stage_precedence($1) >')) return ok([{ above: (STAGE_RANK[params[0]] ?? -1) > 5 }]);
    if (s.startsWith('INSERT INTO encuadres')) { w.log.push('ENSURE_ENCUADRE'); w.encuadreCalls.push({ sql: s, params }); return ok(); }
    if (s.includes('INSERT INTO worker_job_applications')) {
      w.log.push('UPSERT_WJA');
      w.wjaWrites.push(params[2]);
      const prev = w.wja?.stage ?? null;
      const inc = params[2] as string;
      let cur = inc;
      if (prev) {
        if (inc === 'REJECTED' && STAGE_RANK[prev] > 5) cur = prev;
        else cur = STAGE_RANK[inc] >= STAGE_RANK[prev] ? inc : prev;
      }
      w.wja = { stage: cur, score: params[3] };
      return ok([{ previous_stage: prev, current_stage: cur, application_id: 'wja-1' }]);
    }
    if (s.startsWith('UPDATE worker_job_applications')) {
      w.wjaWrites.push('UPDATE');
      if (w.wja) w.wja.stage = 'REJECTED';
      return ok();
    }
    if (s.startsWith('UPDATE encuadres')) { w.encuadreCalls.push({ sql: s, params }); return ok(); }
    if (s.startsWith('INSERT INTO domain_events')) {
      // enqueueDomainEvent (spec 123 SUP-36) traz o nome do evento como parâmetro; os demais, literal no SQL
      w.domainEvents.push(s.includes('(event, payload, trace_id)') ? params[0] : /'(funnel_stage\.[a-z_]+)'/.exec(s)![1]);
      return ok([{ id: 'de-1' }]);
    }
    throw new Error(`SQL não roteado: ${s.slice(0, 80)}`);
  };
  return { query, release: () => undefined };
}

function setup() {
  const w: World = { log: [], receipts: [], wja: null, wjaWrites: [], encuadreCalls: [], domainEvents: [], lastActor: undefined };
  const client = makeClient(w);
  const pool = { connect: async () => client, query: client.query } as unknown as Pool;
  const pubsub = { publish: jest.fn(async () => undefined) };
  const notifier = { notify: jest.fn(async () => undefined) };
  const uc = new ProcessPrescreeningServiceEvent(pool, new TalentumPrescreeningRepository(pool), pubsub as any, notifier as any);
  let n = 100;
  const ev = (o: Partial<PrescreeningServiceEvent> = {}): PrescreeningServiceEvent => ({
    eventId: ID(n++), type: 'INITIATED', sessionId: SESSION, workerId: WORKER, jobPostingId: JOB,
    verdict: null, score: null, source: 'engine', occurredAt: '2026-01-01T10:00:00.000Z', ...o,
  });
  const at = (min: number) => new Date(Date.UTC(2026, 0, 1, 10, min)).toISOString();
  const withdrawn = (o: Partial<PrescreeningServiceEvent> = {}) => ev({ type: 'WITHDRAWN', source: 'worker', ...o });
  const refusals = () => w.encuadreCalls.filter((c) => c.sql.startsWith('UPDATE encuadres') && c.sql.includes("'WORKER_WITHDREW'"));
  /** Toda query que toca WJA ou encuadres, depois de um ponto marcado: a defesa do recibo não deixa passar nenhuma. */
  const touches = () => w.wjaWrites.length + w.encuadreCalls.length;
  return { w, uc, ev, at, withdrawn, refusals, touches };
}

describe('ProcessPrescreeningServiceEvent: WITHDRAWN (DF-21)', () => {
  it('WITHDRAWN sobre sessão aberta: carimba worker_self:<id> e app.move_reason antes do upsert, WJA REJECTED, recibo CARD_MOVED', async () => {
    const { w, uc, ev, withdrawn, at } = setup();
    await uc.execute(ev({ occurredAt: at(0) }));
    expect(await uc.execute(withdrawn({ occurredAt: at(1) }))).toEqual({ outcome: 'CARD_MOVED' });
    const upsert = w.log.lastIndexOf('UPSERT_WJA');
    expect(w.log.lastIndexOf(`UID:worker_self:${WORKER}`)).toBeGreaterThan(-1);
    expect(w.log.lastIndexOf(`UID:worker_self:${WORKER}`)).toBeLessThan(upsert);
    expect(w.log.lastIndexOf('SRC:worker_self')).toBeLessThan(upsert);
    expect(w.log.lastIndexOf('SRC:worker_self')).toBeGreaterThan(-1);
    expect(w.log.lastIndexOf('REASON:WORKER_WITHDREW')).toBeGreaterThan(-1);
    expect(w.log.lastIndexOf('REASON:WORKER_WITHDREW')).toBeLessThan(upsert);
    expect(w.wja?.stage).toBe('REJECTED');
    expect(w.receipts.map((r) => r.card_outcome)).toEqual(['CARD_MOVED', 'CARD_MOVED']);
  });

  it('mesmo eventId 2×: DUPLICATE_EVENT e 1 recibo', async () => {
    const { w, uc, withdrawn } = setup();
    const e = withdrawn();
    await uc.execute(e);
    expect(await uc.execute(e)).toEqual({ outcome: 'DUPLICATE_EVENT' });
    expect(w.receipts).toHaveLength(1);
  });

  it('outro eventId WITHDRAWN da mesma sessão: SKIPPED_WITHDRAWN', async () => {
    const { uc, withdrawn, refusals, at, touches } = setup();
    await uc.execute(withdrawn({ occurredAt: at(1) }));
    const before = touches();
    expect(await uc.execute(withdrawn({ occurredAt: at(2) }))).toEqual({ outcome: 'SKIPPED_WITHDRAWN' });
    expect(touches()).toBe(before);
    expect(refusals()).toHaveLength(1);
  });

  it('ANALYZED/QUALIFIED depois de WITHDRAWN (CA-20): SKIPPED_WITHDRAWN e 0 query em WJA e encuadres', async () => {
    const { w, uc, ev, withdrawn, refusals, at, touches } = setup();
    const e = withdrawn({ occurredAt: at(1) });
    await uc.execute(e);
    expect(await uc.execute(e)).toEqual({ outcome: 'DUPLICATE_EVENT' }); // o mesmo evento de novo
    const before = touches();
    const late = await uc.execute(ev({ type: 'ANALYZED', verdict: 'QUALIFIED', score: 9, source: 'engine', occurredAt: at(5) }));
    expect(late).toEqual({ outcome: 'SKIPPED_WITHDRAWN' });
    expect(touches()).toBe(before);
    expect(w.wja?.stage).toBe('REJECTED');
    expect(refusals()).toHaveLength(1);
    expect(w.domainEvents.filter((d) => d === 'funnel_stage.rejected')).toHaveLength(1);
    expect(w.domainEvents).not.toContain('funnel_stage.rejection_reverted');
    expect(w.log).toContain(`UID:worker_self:${WORKER}`);
    expect(w.receipts.map((r) => r.card_outcome)).toEqual(['CARD_MOVED', 'SKIPPED_WITHDRAWN']);
  });

  it('IN_PROGRESS atrasado depois de WITHDRAWN: SKIPPED_WITHDRAWN', async () => {
    const { uc, ev, withdrawn, at, touches } = setup();
    await uc.execute(withdrawn({ occurredAt: at(1) }));
    const before = touches();
    expect(await uc.execute(ev({ type: 'IN_PROGRESS', occurredAt: at(2) }))).toEqual({ outcome: 'SKIPPED_WITHDRAWN' });
    expect(touches()).toBe(before);
  });

  it('WITHDRAWN antes do INITIATED: cria enquadre e WJA REJECTED; o INITIATED seguinte é SKIPPED_WITHDRAWN', async () => {
    const { w, uc, ev, withdrawn, refusals, at } = setup();
    expect(await uc.execute(withdrawn({ occurredAt: at(2) }))).toEqual({ outcome: 'CARD_MOVED' });
    expect(w.log).toContain('ENSURE_ENCUADRE');
    expect(w.wja?.stage).toBe('REJECTED');
    expect(refusals()).toHaveLength(1);
    expect(await uc.execute(ev({ type: 'INITIATED', occurredAt: at(1) }))).toEqual({ outcome: 'SKIPPED_WITHDRAWN' });
    expect(w.wja?.stage).toBe('REJECTED');
  });

  it('WITHDRAWN sobre sessão já COMPLETED: SKIPPED_STALE_EVENT e 0 escrita', async () => {
    const { w, uc, ev, withdrawn, at, touches } = setup();
    await uc.execute(ev({ type: 'COMPLETED', occurredAt: at(1) }));
    const before = touches();
    expect(await uc.execute(withdrawn({ occurredAt: at(2) }))).toEqual({ outcome: 'SKIPPED_STALE_EVENT' });
    expect(touches()).toBe(before);
    expect(w.wja?.stage).toBe('COMPLETED');
    expect(w.log).not.toContain('REASON:WORKER_WITHDREW');
  });

  it('último movimento do card é de staff:uid-x: SKIPPED_HUMAN_LAST e 0 escrita de etapa', async () => {
    const { w, uc, ev, withdrawn, at, touches } = setup();
    await uc.execute(ev({ occurredAt: at(0) }));
    w.lastActor = 'staff:uid-x';
    const before = touches();
    expect(await uc.execute(withdrawn({ occurredAt: at(1) }))).toEqual({ outcome: 'SKIPPED_HUMAN_LAST' });
    expect(touches()).toBe(before);
    expect(w.wja?.stage).toBe('PRE_SCREENING');
    expect(w.domainEvents).not.toContain('funnel_stage.rejected');
  });

  it('card em SELECTED: CARD_KEPT_HIGHER_STAGE e encuadre intacto', async () => {
    const { w, uc, withdrawn, refusals } = setup();
    w.wja = { stage: 'SELECTED', score: 50 };
    expect(await uc.execute(withdrawn())).toEqual({ outcome: 'CARD_KEPT_HIGHER_STAGE' });
    expect(w.wja?.stage).toBe('SELECTED');
    expect(refusals()).toHaveLength(0);
    expect(w.encuadreCalls.some((c) => c.sql.startsWith('UPDATE encuadres'))).toBe(false);
    expect(w.domainEvents).not.toContain('funnel_stage.rejected');
  });
});
