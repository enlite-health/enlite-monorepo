import type { Pool } from 'pg';
import { logger } from '@shared/logging';
import { TalentumPrescreeningRepository } from '../../../infrastructure/TalentumPrescreeningRepository';
import { ProcessPrescreeningServiceEvent } from '../ProcessPrescreeningServiceEvent';
import type { PrescreeningServiceEvent } from '../../../domain/prescreeningEventContract';

const ID = (n: number) => `11111111-1111-4111-8111-1111111111${String(n).padStart(2, '0')}`;
const SESSION = ID(2), WORKER = ID(3), JOB = ID(4), MERGED_TO = ID(5);
const STATUS_RANK: Record<string, number> = { INITIATED: 0, IN_PROGRESS: 1, COMPLETED: 2, ANALYZED: 3, PENDING: 3, EXPIRED: 4, QUALIFIED: 5, NOT_QUALIFIED: 5, IN_DOUBT: 5 };
const STAGE_RANK: Record<string, number> = { PRE_SCREENING: 1, IN_PROGRESS: 2, COMPLETED: 3, IN_DOUBT: 4, QUALIFIED: 5, REJECTED: 7 };
const mirror = (type: string, verdict: string | null) => (type === 'ANALYZED' || type === 'STATUS_CHANGED') && verdict ? verdict : type;

interface World {
  log: string[];
  receipts: Array<Record<string, any>>;
  wja: { stage: string; score: number } | null;
  wjaWrites: string[];
  encuadreCalls: Array<{ sql: string; params: unknown[] }>;
  domainEvents: string[];
  workers: Map<string, string | null>;
  jobs: Map<string, string>;
  lastActor: string | null | undefined; // undefined = sem trilha
  failWja: boolean;
  priorAutoReject: boolean;
}

function makeWorld(): World {
  return {
    log: [], receipts: [], wja: null, wjaWrites: [], encuadreCalls: [], domainEvents: [],
    workers: new Map([[WORKER, null]]), jobs: new Map([[JOB, 'ACTIVE']]),
    lastActor: undefined, failWja: false, priorAutoReject: false,
  };
}

function makeClient(w: World) {
  const query = async (sql: string, params: any[] = []): Promise<{ rows: any[]; rowCount: number }> => {
    const s = sql.replace(/\s+/g, ' ').trim();
    const ok = (rows: any[] = []) => ({ rows, rowCount: rows.length });
    if (s === 'BEGIN' || s === 'COMMIT' || s === 'ROLLBACK') { w.log.push(s); return ok(); }
    if (/^(SAVEPOINT|RELEASE|ROLLBACK TO)/.test(s) || s.includes('set_config') || s.includes('current_setting')) return ok();
    if (s.includes('pg_advisory_xact_lock')) { w.log.push('LOCK'); return ok(); }
    if (s.includes('FROM prescreening_event_receipt WHERE event_id')) return ok(w.receipts.filter((r) => r.event_id === params[0]).map(() => ({ '?column?': 1 })));
    if (s.includes('FROM prescreening_event_receipt WHERE session_id')) {
      return ok(w.receipts.filter((r) => r.session_id === params[0]).map((r) => ({ event_type: r.event_type, verdict: r.verdict, occurred_at: r.occurred_at })));
    }
    if (s.includes('talentum_status_precedence')) return ok((params[0] as string[]).map((st) => ({ status: st, rank: STATUS_RANK[st] ?? -1 })));
    if (s.startsWith('INSERT INTO prescreening_event_receipt')) {
      if (w.receipts.some((r) => r.event_id === params[0])) return ok();
      w.log.push('RECEIPT');
      w.receipts.push({ event_id: params[0], session_id: params[1], worker_id: params[2], job_posting_id: params[3], event_type: params[4], verdict: params[5], score: params[6], source: params[7], occurred_at: params[8], card_outcome: params[9] });
      return { rows: [], rowCount: 1 };
    }
    if (s.includes('WITH RECURSIVE chain')) {
      if (!w.workers.has(params[0])) return ok();
      const to = w.workers.get(params[0]);
      return ok([to ? { id: to, depth: 1, merged_into_id: null } : { id: params[0], depth: 0, merged_into_id: null }]);
    }
    if (s.includes('FROM job_postings WHERE id')) return w.jobs.has(params[0]) ? ok([{ status: w.jobs.get(params[0]) }]) : ok();
    if (s.startsWith('SELECT h.changed_by')) return w.lastActor === undefined ? ok() : ok([{ changed_by: w.lastActor }]);
    if (s.startsWith('SELECT h.old_value')) return w.wja?.stage === 'REJECTED' ? ok([{ old_value: 'PRE_SCREENING', new_value: 'REJECTED', changed_by: '' }]) : ok();
    if (s.startsWith('SELECT 1 FROM domain_events')) return w.priorAutoReject ? ok([{ x: 1 }]) : ok();
    if (s.includes('funnel_stage_precedence($1) >')) return ok([{ above: (STAGE_RANK[params[0]] ?? -1) > 5 }]);
    if (s.startsWith('INSERT INTO encuadres')) { w.encuadreCalls.push({ sql: s, params }); return ok(); }
    if (s.includes('INSERT INTO worker_job_applications')) {
      if (w.failWja) throw new Error('falha simulada');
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
      if (w.wja) w.wja.stage = s.includes('= $3') ? params[2] : 'REJECTED';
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
  const w = makeWorld();
  const client = makeClient(w);
  const pool = { connect: async () => client, query: client.query } as unknown as Pool;
  const pubsub = { publish: jest.fn(async () => { w.log.push('PUBLISH'); }) };
  const notifier = { notify: jest.fn(async () => undefined) };
  const uc = new ProcessPrescreeningServiceEvent(pool, new TalentumPrescreeningRepository(pool), pubsub as any, notifier as any);
  let n = 100;
  const ev = (o: Partial<PrescreeningServiceEvent> = {}): PrescreeningServiceEvent => ({
    eventId: ID(n++), type: 'INITIATED', sessionId: SESSION, workerId: WORKER, jobPostingId: JOB,
    verdict: null, score: null, source: 'engine', occurredAt: '2026-01-01T10:00:00.000Z', ...o,
  });
  const at = (min: number) => new Date(Date.UTC(2026, 0, 1, 10, min)).toISOString();
  return { w, uc, pubsub, notifier, ev, at };
}

describe('ProcessPrescreeningServiceEvent', () => {
  it('INITIATED novo: enquadre por ids sem nome nem telefone, WJA PRE_SCREENING, recibo CARD_MOVED', async () => {
    const { w, uc, ev } = setup();
    expect(await uc.execute(ev())).toEqual({ outcome: 'CARD_MOVED' });
    expect(w.wja?.stage).toBe('PRE_SCREENING');
    expect(w.encuadreCalls).toHaveLength(1);
    expect(w.encuadreCalls[0].sql).not.toMatch(/worker_raw_name|worker_raw_phone/);
    expect(w.encuadreCalls[0].sql).toContain("'prescreening'");
    // $1/$2 sem cast dão 42P08 no Postgres real (md5 + text infere tipos conflitantes); o mock de banco não pega
    expect(w.encuadreCalls[0].sql).toContain('$1::uuid, $2::uuid');
    expect(w.receipts.map((r) => r.card_outcome)).toEqual(['CARD_MOVED']);
  });

  it('ANALYZED/QUALIFIED score 7,5: WJA QUALIFIED, match_score 7,5, domain_event qualified, publicação só depois do COMMIT', async () => {
    const { w, uc, pubsub, ev } = setup();
    await uc.execute(ev({ type: 'ANALYZED', verdict: 'QUALIFIED', score: 7.5 }));
    expect(w.wja).toEqual({ stage: 'QUALIFIED', score: 7.5 });
    expect(w.domainEvents).toContain('funnel_stage.qualified');
    expect(pubsub.publish).toHaveBeenCalledWith('talentum-prescreening-qualified', { eventId: 'de-1' });
    expect(w.log.indexOf('COMMIT')).toBeGreaterThan(-1);
    expect(w.log.indexOf('PUBLISH')).toBeGreaterThan(w.log.indexOf('COMMIT'));
  });

  it('ANALYZED sem média (falha do motor): match_score NULL, nunca 0 (D-21)', async () => {
    const { w, uc, ev } = setup();
    await uc.execute(ev({ type: 'ANALYZED', verdict: 'IN_DOUBT', score: null }));
    expect(w.wja?.score).toBeNull();
  });

  it('ANALYZED/IN_DOUBT: etapa IN_DOUBT', async () => {
    const { w, uc, ev } = setup();
    await uc.execute(ev({ type: 'ANALYZED', verdict: 'IN_DOUBT', score: 5 }));
    expect(w.wja?.stage).toBe('IN_DOUBT');
  });

  it('ANALYZED/NOT_QUALIFIED: REJECTED, RECHAZADO/TALENTUM_NOT_QUALIFIED, evento de auditoria já processed', async () => {
    const { w, uc, ev } = setup();
    await uc.execute(ev({ type: 'ANALYZED', verdict: 'NOT_QUALIFIED', score: 2 }));
    expect(w.wja?.stage).toBe('REJECTED');
    expect(w.encuadreCalls.some((c) => c.sql.includes('TALENTUM_NOT_QUALIFIED'))).toBe(true);
    expect(w.domainEvents).toEqual(expect.arrayContaining(['funnel_stage.not_qualified', 'funnel_stage.rejected']));
  });

  it('mesmo eventId 2×: DUPLICATE_EVENT e 0 escrita', async () => {
    const { w, uc, ev } = setup();
    const e = ev();
    await uc.execute(e);
    const writes = w.wjaWrites.length;
    const encuadres = w.encuadreCalls.length;
    expect(await uc.execute(e)).toEqual({ outcome: 'DUPLICATE_EVENT' });
    expect(w.receipts).toHaveLength(1);
    expect(w.wjaWrites).toHaveLength(writes);
    expect(w.encuadreCalls).toHaveLength(encuadres);
  });

  it('o lock da sessão é a 1ª query', async () => {
    const { w, uc, ev } = setup();
    await uc.execute(ev());
    expect(w.log.slice(0, 2)).toEqual(['BEGIN', 'LOCK']);
  });

  it('COMPLETED depois de QUALIFIED: CARD_KEPT_HIGHER_STAGE', async () => {
    const { uc, ev, at } = setup();
    await uc.execute(ev({ type: 'ANALYZED', verdict: 'QUALIFIED', score: 8, occurredAt: at(1) }));
    expect(await uc.execute(ev({ type: 'COMPLETED', occurredAt: at(2) }))).toEqual({ outcome: 'CARD_KEPT_HIGHER_STAGE' });
  });

  it('EXPIRED depois de QUALIFIED: SKIPPED_LATE_EXPIRED e 0 escrita em WJA', async () => {
    const { w, uc, ev, at } = setup();
    await uc.execute(ev({ type: 'ANALYZED', verdict: 'QUALIFIED', score: 8, occurredAt: at(1) }));
    const writes = w.wjaWrites.length;
    expect(await uc.execute(ev({ type: 'EXPIRED', verdict: 'EXPIRED', occurredAt: at(2) }))).toEqual({ outcome: 'SKIPPED_LATE_EXPIRED' });
    expect(w.wjaWrites).toHaveLength(writes);
    expect(w.wja?.stage).toBe('QUALIFIED');
  });

  it('QUALIFIED depois de EXPIRED: o card sai de REJECTED (chama a reversão)', async () => {
    const { w, uc, ev, at } = setup();
    await uc.execute(ev({ type: 'EXPIRED', verdict: 'EXPIRED', occurredAt: at(1) }));
    expect(w.wja?.stage).toBe('REJECTED');
    w.priorAutoReject = true;
    w.lastActor = '';
    await uc.execute(ev({ type: 'ANALYZED', verdict: 'QUALIFIED', score: 9, occurredAt: at(2) }));
    expect(w.domainEvents).toContain('funnel_stage.rejection_reverted');
    expect(w.wja?.stage).toBe('QUALIFIED');
  });

  it('veredito mais antigo chegando depois: SKIPPED_STALE_EVENT', async () => {
    const { w, uc, ev, at } = setup();
    await uc.execute(ev({ type: 'ANALYZED', verdict: 'QUALIFIED', score: 8, occurredAt: at(5) }));
    const writes = w.wjaWrites.length;
    expect(await uc.execute(ev({ type: 'ANALYZED', verdict: 'NOT_QUALIFIED', score: 1, occurredAt: at(1) }))).toEqual({ outcome: 'SKIPPED_STALE_EVENT' });
    expect(w.wjaWrites).toHaveLength(writes);
    expect(w.receipts.map((r) => r.card_outcome)).toContain('SKIPPED_STALE_EVENT');
  });

  it('worker inexistente: SKIPPED_NO_WORKER_OR_JOB, recibo gravado, 0 WJA', async () => {
    const { w, uc, ev } = setup();
    w.workers.clear();
    expect(await uc.execute(ev())).toEqual({ outcome: 'SKIPPED_NO_WORKER_OR_JOB' });
    expect(w.receipts).toHaveLength(1);
    expect(w.wjaWrites).toHaveLength(0);
  });

  it('worker fundido: WJA recebe o canônico', async () => {
    const { w, uc, ev } = setup();
    w.workers.set(WORKER, MERGED_TO);
    await uc.execute(ev());
    expect(w.encuadreCalls[0].params[0]).toBe(MERGED_TO);
    expect(w.wja?.stage).toBe('PRE_SCREENING');
  });

  it('vaga inexistente: SKIPPED_NO_WORKER_OR_JOB', async () => {
    const { w, uc, ev } = setup();
    w.jobs.clear();
    expect(await uc.execute(ev())).toEqual({ outcome: 'SKIPPED_NO_WORKER_OR_JOB' });
  });

  it('vaga DE_BAJA: SKIPPED_VACANCY_INACTIVE', async () => {
    const { w, uc, ev } = setup();
    w.jobs.set(JOB, 'DE_BAJA');
    expect(await uc.execute(ev())).toEqual({ outcome: 'SKIPPED_VACANCY_INACTIVE' });
    expect(w.wjaWrites).toHaveLength(0);
  });

  it('falha no upsert do WJA: erro sobe e o recibo NÃO é gravado', async () => {
    const { w, uc, ev } = setup();
    w.failWja = true;
    await expect(uc.execute(ev())).rejects.toThrow('falha simulada');
    expect(w.receipts).toHaveLength(0);
    expect(w.log).toContain('ROLLBACK');
  });

  it('ANALYZED com veredito diferente do guardado sobre card movido por staff: SKIPPED_HUMAN_CONFLICT e notificador chamado com o sessionId', async () => {
    const { w, uc, notifier, ev, at } = setup();
    w.receipts.push({ event_id: ID(90), session_id: SESSION, event_type: 'ANALYZED', verdict: 'QUALIFIED', occurred_at: at(1) });
    w.wja = { stage: 'QUALIFIED', score: 80 };
    w.lastActor = 'staff-uid-1';
    const out = await uc.execute(ev({ type: 'ANALYZED', verdict: 'NOT_QUALIFIED', source: 'engine', occurredAt: at(2) }));
    expect(out).toEqual({ outcome: 'SKIPPED_HUMAN_CONFLICT' });
    expect(notifier.notify).toHaveBeenCalledWith(expect.anything(), { workerId: WORKER, jobPostingId: JOB, talentumPrescreeningId: SESSION });
  });

  it('o log do resultado só tem eventId, sessionId, type e outcome', async () => {
    const { uc, ev } = setup();
    const spy = jest.spyOn(logger, 'info').mockImplementation(() => undefined as never);
    const e = ev();
    await uc.execute(e);
    const calls = spy.mock.calls.filter((c) => JSON.stringify(c).includes(e.eventId));
    expect(calls).toHaveLength(1);
    const payload = calls[0][0] as Record<string, unknown>;
    expect(Object.keys(payload).filter((k) => k !== 'msg').sort()).toEqual(['eventId', 'outcome', 'sessionId', 'type']);
    spy.mockRestore();
  });
});
