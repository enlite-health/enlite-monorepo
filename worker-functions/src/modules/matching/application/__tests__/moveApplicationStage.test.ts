import type { PoolClient } from 'pg';
import { moveApplicationStage, type MoveApplicationStageInput } from '../moveApplicationStage';

/**
 * moveApplicationStage — o miolo da mudança de estágio (spec 052, T-30a). O client é um
 * dublê que responde à leitura da etapa anterior e registra toda query, para provar o que
 * é (e o que NÃO é) escrito.
 */

type Row = { application_funnel_stage: string | null; source: string | null; messaged_at: string | null };

function fakeClient(prev: Row | null, reachedCompleted = true) {
  const query = jest.fn(async (sql: string) => {
    if (/FROM worker_job_applications WHERE worker_id/.test(sql)) return { rows: prev ? [prev] : [] };
    if (/AS reached/.test(sql)) return { rows: [{ reached: reachedCompleted }] };
    if (/INSERT INTO domain_events/.test(sql)) return { rows: [{ id: 'evt-1' }] };
    if (/INSERT INTO worker_job_applications/.test(sql)) return { rows: [{ id: 'wja-9' }] };
    return { rows: [] };
  });
  return { client: { query } as unknown as PoolClient, query };
}

const SENT = '2026-10-01T10:00:00Z';
const from = (stage: string): Row => ({ application_funnel_stage: stage, source: 'manual', messaged_at: SENT });
const base: MoveApplicationStageInput = {
  workerId: 'w1', jobPostingId: 'j1', encuadreId: 'e1', targetStage: 'SELECTED', actorUid: 'staff-1',
};
const writes = (q: jest.Mock) =>
  q.mock.calls.map((c) => c[0] as string).filter((s) => /INSERT|UPDATE|set_config/i.test(s));

describe('moveApplicationStage', () => {
  it('(a) sem options, PRE_SCREENING → SELECTED sem motivo recusa MOVE_REASON_REQUIRED/JUMP e NÃO escreve', async () => {
    const { client, query } = fakeClient(from('PRE_SCREENING'));
    const r = await moveApplicationStage(client, base);
    expect(r).toEqual({ moved: false, code: 'MOVE_REASON_REQUIRED', reason: 'JUMP' });
    expect(writes(query)).toHaveLength(0);
  });

  it('(b) com skipJumpReason, PRE_SCREENING → SELECTED e → QUICK_RESPONSE_TEAM movem sem motivo', async () => {
    const a = fakeClient(from('PRE_SCREENING'));
    const rSel = await moveApplicationStage(a.client, base, { skipJumpReason: true });
    expect(rSel).toEqual({ moved: true, previousStage: 'PRE_SCREENING', eventId: 'evt-1' });
    expect(a.query.mock.calls.some((c) => /INSERT INTO worker_job_applications/.test(c[0]))).toBe(true);
    expect(a.query.mock.calls.some((c) => /UPDATE encuadres SET resultado = 'SELECCIONADO'/.test(c[0]))).toBe(true);

    const b = fakeClient(from('PRE_SCREENING'));
    const rQrt = await moveApplicationStage(b.client, { ...base, targetStage: 'QUICK_RESPONSE_TEAM' }, { skipJumpReason: true });
    expect(rQrt).toEqual({ moved: true, previousStage: 'PRE_SCREENING', eventId: null });
  });

  it('(c) com skipJumpReason, PRE_SCREENING → REJECTED sem motivo continua recusando ENTER_REJECTED', async () => {
    const { client, query } = fakeClient(from('PRE_SCREENING'));
    const r = await moveApplicationStage(client, { ...base, targetStage: 'REJECTED' }, { skipJumpReason: true });
    expect(r).toEqual({ moved: false, code: 'MOVE_REASON_REQUIRED', reason: 'ENTER_REJECTED' });
    expect(writes(query)).toHaveLength(0);
  });

  it('(d) com skipJumpReason, REJECTED → COMPLETED sem motivo continua recusando LEAVE_REJECTED', async () => {
    const { client, query } = fakeClient(from('REJECTED'));
    const r = await moveApplicationStage(client, { ...base, targetStage: 'COMPLETED' }, { skipJumpReason: true });
    expect(r).toEqual({ moved: false, code: 'MOVE_REASON_REQUIRED', reason: 'LEAVE_REJECTED' });
    expect(writes(query)).toHaveLength(0);
  });

  it('(e) eventSource vai no payload do evento; o default é kanban', async () => {
    const payloadOf = (q: jest.Mock) =>
      JSON.parse(q.mock.calls.find((c) => /INSERT INTO domain_events/.test(c[0]))![1][1]);

    const enq = fakeClient(from('COMPLETED'));
    await moveApplicationStage(enq.client, base, { eventSource: 'enquadre' });
    expect(payloadOf(enq.query)).toMatchObject({ source: 'enquadre', previousStage: 'COMPLETED', actorUid: 'staff-1' });

    const def = fakeClient(from('COMPLETED'));
    await moveApplicationStage(def.client, base);
    expect(payloadOf(def.query).source).toBe('kanban');
  });

  it('(f) QUICK_RESPONSE_TEAM não emite evento (como hoje)', async () => {
    const { client, query } = fakeClient(from('SELECTED'));
    const r = await moveApplicationStage(client, { ...base, targetStage: 'QUICK_RESPONSE_TEAM' });
    expect(r).toEqual({ moved: true, previousStage: 'SELECTED', eventId: null });
    expect(query.mock.calls.some((c) => /INSERT INTO domain_events/.test(c[0]))).toBe(false);
  });

  it('motivo válido é carimbado antes do upsert; motivo fora da lista recusa MOVE_REASON_INVALID', async () => {
    const ok = fakeClient(from('PRE_SCREENING'));
    await moveApplicationStage(ok.client, { ...base, reasonCategory: 'OTHER' });
    const sqls = ok.query.mock.calls.map((c) => c[0] as string);
    expect(sqls.findIndex((s) => /set_config\('app.move_reason'/.test(s))).toBeLessThan(
      sqls.findIndex((s) => /INSERT INTO worker_job_applications/.test(s)),
    );

    const bad = fakeClient(from('PRE_SCREENING'));
    const r = await moveApplicationStage(bad.client, { ...base, reasonCategory: 'NAO_EXISTE' });
    expect(r).toEqual({ moved: false, code: 'MOVE_REASON_INVALID', reason: 'JUMP' });
    expect(writes(bad.query)).toHaveLength(0);
  });

  it('(g) encuadreId null (par sem encuadre): o upsert e o evento acontecem, NENHUM UPDATE encuadres', async () => {
    const sel = fakeClient(from('PRE_SCREENING'));
    const rSel = await moveApplicationStage(sel.client, { ...base, encuadreId: null }, { skipJumpReason: true });
    expect(rSel).toEqual({ moved: true, previousStage: 'PRE_SCREENING', eventId: 'evt-1' });
    expect(sel.query.mock.calls.some((c) => /INSERT INTO worker_job_applications/.test(c[0]))).toBe(true);
    expect(sel.query.mock.calls.some((c) => /UPDATE encuadres/.test(c[0]))).toBe(false);

    const rej = fakeClient(from('PRE_SCREENING'));
    await moveApplicationStage(rej.client, { ...base, encuadreId: null, targetStage: 'REJECTED', reasonCategory: 'OTHER' }, { skipJumpReason: true });
    expect(rej.query.mock.calls.some((c) => /UPDATE encuadres/.test(c[0]))).toBe(false);
  });

  it('(h) REJECTED → COMPLETED de quem NUNCA esteve em Completado recusa COMPLETED_NOT_REACHED antes do motivo e NÃO escreve', async () => {
    const { client, query } = fakeClient(from('REJECTED'), false);
    const r = await moveApplicationStage(client, { ...base, targetStage: 'COMPLETED', reasonCategory: 'REJEITADO_POR_ENGANO' });
    expect(r).toEqual({ moved: false, code: 'COMPLETED_NOT_REACHED' });
    expect(writes(query)).toHaveLength(0);
  });

  it('(i) REJECTED → COMPLETED de quem já esteve em Completado move com o motivo de saída', async () => {
    const { client, query } = fakeClient(from('REJECTED'), true);
    const r = await moveApplicationStage(client, { ...base, targetStage: 'COMPLETED', reasonCategory: 'REJEITADO_POR_ENGANO' });
    expect(r).toMatchObject({ moved: true, previousStage: 'REJECTED' });
    expect(query.mock.calls.some((c) => /INSERT INTO worker_job_applications/.test(c[0]))).toBe(true);
  });

  it('(j) a checagem de passagem por Completado só roda saindo de REJECTED para a coluna Completado', async () => {
    const { client, query } = fakeClient(from('SELECTED'), false);
    await moveApplicationStage(client, { ...base, targetStage: 'COMPLETED' }, { skipJumpReason: true });
    expect(query.mock.calls.some((c) => /AS reached/.test(c[0]))).toBe(false);
  });
});

describe('moveApplicationStage — application.created (spec 123, SUP-18)', () => {
  const appEvents = (q: jest.Mock) =>
    q.mock.calls
      .filter((c) => /INSERT INTO domain_events/.test(c[0]) && c[1][0] === 'application.created')
      .map((c) => JSON.parse(c[1][1]));

  it('arrastar quem NÃO tinha candidatura cria a linha e emite application.created {source: kanban}', async () => {
    const { client, query } = fakeClient(null);
    await moveApplicationStage(client, { ...base, targetStage: 'PRE_SCREENING' }, { skipJumpReason: true });
    expect(appEvents(query)).toEqual([{ applicationId: 'wja-9', workerId: 'w1', vacancyId: 'j1', source: 'kanban' }]);
  });

  it('mover candidatura que JÁ existia (mesmo vindo de INVITED) não emite: não é candidatura criada', async () => {
    const a = fakeClient(from('PRE_SCREENING'));
    await moveApplicationStage(a.client, base, { skipJumpReason: true });
    const b = fakeClient(from('INVITED'));
    await moveApplicationStage(b.client, { ...base, targetStage: 'PRE_SCREENING' }, { skipJumpReason: true });
    expect(appEvents(a.query)).toEqual([]);
    expect(appEvents(b.query)).toEqual([]);
  });

  it('criar a linha já em INVITED (convite, não postulação) não emite', async () => {
    const { client, query } = fakeClient(null);
    await moveApplicationStage(client, { ...base, targetStage: 'INVITED' }, { skipJumpReason: true });
    expect(appEvents(query)).toEqual([]);
  });
});

describe('moveApplicationStage — application.rejected (rejeição à mão para a régua do questionário)', () => {
  const rejectedEvents = (q: jest.Mock) =>
    q.mock.calls
      .filter((c) => /INSERT INTO domain_events/.test(c[0]) && c[1][0] === 'application.rejected')
      .map((c) => JSON.parse(c[1][1]));

  it('levar a candidatura a REJECTED emite application.rejected com ids, depois do upsert', async () => {
    const { client, query } = fakeClient(from('PRE_SCREENING'));
    await moveApplicationStage(client, { ...base, targetStage: 'REJECTED', reasonCategory: 'OTHER' });
    expect(rejectedEvents(query)).toEqual([{ applicationId: 'wja-9', workerId: 'w1', vacancyId: 'j1' }]);
    const sqls = query.mock.calls.map((c) => c[0] as string);
    const upsertAt = sqls.findIndex((s) => /INSERT INTO worker_job_applications/.test(s));
    const eventAt = (query.mock.calls as unknown as Array<[string, unknown[]?]>)
      .findIndex((c) => /INSERT INTO domain_events/.test(c[0]) && c[1]?.[0] === 'application.rejected');
    expect(upsertAt).toBeLessThan(eventAt);
  });

  it('já estava REJECTED (só troca o motivo) ou foi para outra etapa: não emite', async () => {
    const again = fakeClient(from('REJECTED'));
    await moveApplicationStage(again.client, { ...base, targetStage: 'REJECTED', reasonCategory: 'OTHER' });
    const other = fakeClient(from('PRE_SCREENING'));
    await moveApplicationStage(other.client, base, { skipJumpReason: true });
    expect(rejectedEvents(again.query)).toEqual([]);
    expect(rejectedEvents(other.query)).toEqual([]);
  });

  it('recusa (sem motivo) não emite nada', async () => {
    const { client, query } = fakeClient(from('PRE_SCREENING'));
    await moveApplicationStage(client, { ...base, targetStage: 'REJECTED' });
    expect(rejectedEvents(query)).toEqual([]);
  });
});
