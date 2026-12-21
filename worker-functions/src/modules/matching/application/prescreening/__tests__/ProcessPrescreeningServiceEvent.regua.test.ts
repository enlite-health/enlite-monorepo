import type { Pool } from 'pg';
import { TalentumPrescreeningRepository } from '../../../infrastructure/TalentumPrescreeningRepository';
import { ProcessPrescreeningServiceEvent } from '../ProcessPrescreeningServiceEvent';
import type { PrescreeningServiceEvent } from '../../../domain/prescreeningEventContract';

// spec 123 T049: o consumidor encaminha COMPLETED/ANALYZED à régua DENTRO da transação do evento — falha da régua desfaz o recibo
// e o Pub/Sub reentrega (depois do COMMIT a reentrega viraria DUPLICATE_EVENT e a régua perderia o evento).
const ID = (n: number) => `33333333-3333-4333-8333-3333333333${String(n).padStart(2, '0')}`;
const SESSION = ID(2), WORKER = ID(3), JOB = ID(4), MERGED_TO = ID(5), WJA = ID(6);
const STATUS_RANK: Record<string, number> = { INITIATED: 0, IN_PROGRESS: 1, COMPLETED: 2, ANALYZED: 3, PENDING: 3, EXPIRED: 4, QUALIFIED: 5, NOT_QUALIFIED: 5, IN_DOUBT: 5 };

interface World {
  log: string[];
  receipts: Array<Record<string, any>>;
  workers: Map<string, string | null>;
  jobs: Map<string, string>;
  wjaStage: string | null;
  events: Array<{ event: string; payload: Record<string, unknown> }>;
}

function makeClient(w: World) {
  const query = async (sql: string, params: any[] = []): Promise<{ rows: any[]; rowCount: number }> => {
    const s = sql.replace(/\s+/g, ' ').trim();
    const ok = (rows: any[] = []) => ({ rows, rowCount: rows.length });
    if (s === 'BEGIN' || s === 'COMMIT' || s === 'ROLLBACK') { w.log.push(s); return ok(); }
    if (/^(SAVEPOINT|RELEASE|ROLLBACK TO)/.test(s) || s.includes('set_config') || s.includes('current_setting')) return ok();
    if (s.includes('pg_advisory_xact_lock')) return ok();
    if (s.includes('FROM prescreening_event_receipt WHERE event_id')) return ok(w.receipts.filter((r) => r.event_id === params[0]).map(() => ({ x: 1 })));
    if (s.includes('FROM prescreening_event_receipt WHERE session_id')) {
      return ok(w.receipts.filter((r) => r.session_id === params[0]).map((r) => ({ event_type: r.event_type, verdict: r.verdict, occurred_at: r.occurred_at })));
    }
    if (s.includes('talentum_status_precedence')) return ok((params[0] as string[]).map((st) => ({ status: st, rank: STATUS_RANK[st] ?? -1 })));
    if (s.startsWith('INSERT INTO prescreening_event_receipt')) {
      if (w.receipts.some((r) => r.event_id === params[0])) return ok();
      w.log.push('RECEIPT');
      w.receipts.push({ event_id: params[0], session_id: params[1], event_type: params[4], verdict: params[5], occurred_at: params[8] });
      return { rows: [], rowCount: 1 };
    }
    if (s.includes('WITH RECURSIVE chain')) {
      if (!w.workers.has(params[0])) return ok();
      const to = w.workers.get(params[0]);
      return ok([to ? { id: to, depth: 1, merged_into_id: null } : { id: params[0], depth: 0, merged_into_id: null }]);
    }
    if (s.includes('FROM job_postings WHERE id')) return w.jobs.has(params[0]) ? ok([{ status: w.jobs.get(params[0]) }]) : ok();
    if (s.startsWith('SELECT h.changed_by') || s.startsWith('SELECT h.old_value') || s.startsWith('SELECT 1 FROM domain_events')) return ok();
    if (s.includes('funnel_stage_precedence($1) >')) return ok([{ above: false }]);
    if (s.startsWith('INSERT INTO encuadres') || s.startsWith('UPDATE encuadres')) return ok();
    if (s.includes('INSERT INTO worker_job_applications')) {
      w.log.push('UPSERT_WJA');
      const prev = w.wjaStage;
      w.wjaStage = params[2];
      return ok([{ previous_stage: prev, current_stage: params[2], application_id: WJA }]);
    }
    if (s.startsWith('UPDATE worker_job_applications')) return ok();
    if (s.startsWith('INSERT INTO domain_events (event, payload, trace_id)')) { // enqueueDomainEvent (os demais trazem o evento literal no SQL)
      w.log.push(`EVENT:${params[0]}`);
      w.events.push({ event: params[0], payload: JSON.parse(params[1]) });
      return ok([{ id: 'de-1' }]);
    }
    if (s.startsWith('INSERT INTO domain_events')) return ok([{ id: 'de-1' }]);
    throw new Error(`SQL não roteado: ${s.slice(0, 80)}`);
  };
  return { query, release: () => undefined };
}

function setup() {
  const w: World = { log: [], receipts: [], workers: new Map([[WORKER, null]]), jobs: new Map([[JOB, 'ACTIVE']]), wjaStage: null, events: [] };
  const client = makeClient(w);
  const pool = { connect: async () => client, query: client.query } as unknown as Pool;
  const pubsub = { publish: jest.fn(async () => undefined) };
  const notifier = { notify: jest.fn(async () => undefined) };
  const regua = jest.fn(async (e: unknown) => { w.log.push(`REGUA:${JSON.stringify(e)}`); });
  const uc = new ProcessPrescreeningServiceEvent(pool, new TalentumPrescreeningRepository(pool), pubsub as any, notifier as any, regua);
  let n = 100;
  const ev = (o: Partial<PrescreeningServiceEvent> = {}): PrescreeningServiceEvent => ({
    eventId: ID(n++), type: 'INITIATED', sessionId: SESSION, workerId: WORKER, jobPostingId: JOB,
    verdict: null, score: null, source: 'engine', occurredAt: '2026-01-01T10:00:00.000Z', ...o,
  });
  const at = (min: number) => new Date(Date.UTC(2026, 0, 1, 10, min)).toISOString();
  return { w, uc, regua, ev, at };
}

describe('ProcessPrescreeningServiceEvent → régua (spec 123 T049)', () => {
  it('COMPLETED: encaminha tipo, veredito e ids à régua, depois do card e ANTES do recibo e do COMMIT', async () => {
    const { w, uc, regua, ev } = setup();
    await uc.execute(ev({ type: 'COMPLETED' }));
    expect(regua).toHaveBeenCalledTimes(1);
    expect(regua).toHaveBeenCalledWith({ type: 'COMPLETED', verdict: null, workerId: WORKER, jobPostingId: JOB });
    const at = (m: string) => w.log.findIndex((l) => l.startsWith(m));
    expect(at('UPSERT_WJA')).toBeLessThan(at('REGUA:'));
    expect(at('REGUA:')).toBeLessThan(at('RECEIPT'));
    expect(at('RECEIPT')).toBeLessThan(at('COMMIT'));
  });

  it('ANALYZED/QUALIFIED: o veredito vai junto', async () => {
    const { uc, regua, ev } = setup();
    await uc.execute(ev({ type: 'ANALYZED', verdict: 'QUALIFIED', score: 8 }));
    expect(regua).toHaveBeenCalledWith({ type: 'ANALYZED', verdict: 'QUALIFIED', workerId: WORKER, jobPostingId: JOB });
  });

  it('worker fundido: a régua recebe o worker canônico, não o do evento', async () => {
    const { w, uc, regua, ev } = setup();
    w.workers.set(WORKER, MERGED_TO);
    await uc.execute(ev({ type: 'COMPLETED' }));
    expect(regua).toHaveBeenCalledWith(expect.objectContaining({ workerId: MERGED_TO }));
  });

  it('régua falha: o erro sobe, a transação desfaz (ROLLBACK, sem COMMIT) e a reentrega do MESMO eventId encaminha de novo', async () => {
    const { w, uc, regua, ev } = setup();
    const e = ev({ type: 'COMPLETED' });
    regua.mockRejectedValueOnce(new Error('régua indisponível'));
    await expect(uc.execute(e)).rejects.toThrow('régua indisponível');
    expect(w.log).toContain('ROLLBACK');
    expect(w.log).not.toContain('COMMIT');
    w.receipts.length = 0; // o banco real desfez o recibo no ROLLBACK; o fake em memória não
    await uc.execute(e);
    expect(regua).toHaveBeenCalledTimes(2);
  });

  it('DUPLICATE_EVENT não reencaminha', async () => {
    const { uc, regua, ev } = setup();
    const e = ev({ type: 'COMPLETED' });
    await uc.execute(e);
    expect(await uc.execute(e)).toEqual({ outcome: 'DUPLICATE_EVENT' });
    expect(regua).toHaveBeenCalledTimes(1);
  });

  it('vaga DE_BAJA e worker inexistente não chegam à régua (SKIPPED)', async () => {
    const a = setup();
    a.w.jobs.set(JOB, 'DE_BAJA');
    expect(await a.uc.execute(a.ev({ type: 'COMPLETED' }))).toEqual({ outcome: 'SKIPPED_VACANCY_INACTIVE' });
    const b = setup();
    b.w.workers.clear();
    expect(await b.uc.execute(b.ev({ type: 'COMPLETED' }))).toEqual({ outcome: 'SKIPPED_NO_WORKER_OR_JOB' });
    expect(a.regua).not.toHaveBeenCalled();
    expect(b.regua).not.toHaveBeenCalled();
  });

  it('evento velho (SKIPPED_STALE_EVENT) não chega à régua', async () => {
    const { uc, regua, ev, at } = setup();
    await uc.execute(ev({ type: 'ANALYZED', verdict: 'QUALIFIED', score: 8, occurredAt: at(5) }));
    regua.mockClear();
    expect(await uc.execute(ev({ type: 'ANALYZED', verdict: 'NOT_QUALIFIED', score: 1, occurredAt: at(1) }))).toEqual({ outcome: 'SKIPPED_STALE_EVENT' });
    expect(regua).not.toHaveBeenCalled();
  });

  it('desistência (WITHDRAWN) aplicada: a régua recebe WITHDRAWN (para a R03) DEPOIS da recusa e ANTES do recibo e do COMMIT', async () => {
    const { w, uc, regua, ev } = setup();
    await uc.execute(ev({ type: 'WITHDRAWN', source: 'worker' }));
    expect(regua).toHaveBeenCalledTimes(1);
    expect(regua).toHaveBeenCalledWith({ type: 'WITHDRAWN', verdict: null, workerId: WORKER, jobPostingId: JOB });
    const at = (m: string) => w.log.findIndex((l) => l.startsWith(m));
    expect(at('UPSERT_WJA')).toBeLessThan(at('REGUA:'));
    expect(at('REGUA:')).toBeLessThan(at('RECEIPT'));
    expect(at('RECEIPT')).toBeLessThan(at('COMMIT'));
  });

  it('desistência depois de concluir (SKIPPED_STALE_EVENT) não chega à régua', async () => {
    const { uc, regua, ev, at } = setup();
    await uc.execute(ev({ type: 'COMPLETED', occurredAt: at(1) }));
    regua.mockClear();
    expect(await uc.execute(ev({ type: 'WITHDRAWN', source: 'worker', occurredAt: at(2) }))).toEqual({ outcome: 'SKIPPED_STALE_EVENT' });
    expect(regua).not.toHaveBeenCalled();
  });

  it('sem régua injetada (composição antiga): processa como antes', async () => {
    const { w, ev } = setup();
    const client = makeClient(w);
    const pool = { connect: async () => client, query: client.query } as unknown as Pool;
    const uc = new ProcessPrescreeningServiceEvent(pool, new TalentumPrescreeningRepository(pool), { publish: jest.fn() } as any, { notify: jest.fn() } as any);
    await expect(uc.execute(ev({ type: 'COMPLETED' }))).resolves.toEqual({ outcome: expect.any(String) });
  });
});

describe('ProcessPrescreeningServiceEvent → application.created (spec 123 SUP-36, T075b)', () => {
  const created = (w: World) => w.events.filter((e) => e.event === 'application.created');

  it('o upsert CRIA a candidatura (previousStage nulo): enfileira application.created na MESMA transação, antes do recibo e do COMMIT', async () => {
    const { w, uc, ev } = setup();
    await uc.execute(ev({ type: 'INITIATED' }));
    expect(created(w)).toEqual([{ event: 'application.created', payload: { applicationId: WJA, workerId: WORKER, vacancyId: JOB, source: 'portal' } }]);
    const at = (m: string) => w.log.findIndex((l) => l.startsWith(m));
    expect(at('UPSERT_WJA')).toBeLessThan(at('EVENT:application.created'));
    expect(at('EVENT:application.created')).toBeLessThan(at('RECEIPT'));
    expect(at('RECEIPT')).toBeLessThan(at('COMMIT'));
  });

  it('a candidatura já existia (a tela/portal criou antes): não emite de novo', async () => {
    const { w, uc, ev } = setup();
    w.wjaStage = 'INITIATED';
    await uc.execute(ev({ type: 'IN_PROGRESS' }));
    expect(created(w)).toHaveLength(0);
  });

  it('convidado que se postula (INVITED → pré-seleção pelo chat): a postulação nasce agora e emite application.created', async () => {
    const { w, uc, ev } = setup();
    w.wjaStage = 'INVITED';
    await uc.execute(ev({ type: 'INITIATED' }));
    expect(created(w)).toEqual([{ event: 'application.created', payload: { applicationId: WJA, workerId: WORKER, vacancyId: JOB, source: 'portal' } }]);
  });

  it('segundo evento da sessão (a candidatura já foi criada pelo primeiro): emite uma vez só', async () => {
    const { w, uc, ev, at } = setup();
    await uc.execute(ev({ type: 'INITIATED' }));
    await uc.execute(ev({ type: 'IN_PROGRESS', occurredAt: at(1) }));
    expect(created(w)).toHaveLength(1);
  });

  it('reentrega do MESMO eventId (DUPLICATE_EVENT): não emite de novo', async () => {
    const { w, uc, ev } = setup();
    const e = ev({ type: 'INITIATED' });
    await uc.execute(e);
    await uc.execute(e);
    expect(created(w)).toHaveLength(1);
  });

  it('worker fundido: o evento leva o worker canônico', async () => {
    const { w, uc, ev } = setup();
    w.workers.set(WORKER, MERGED_TO);
    await uc.execute(ev({ type: 'INITIATED' }));
    expect(created(w)[0].payload).toMatchObject({ workerId: MERGED_TO });
  });
});
