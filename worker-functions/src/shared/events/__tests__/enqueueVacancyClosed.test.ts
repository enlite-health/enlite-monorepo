import { enqueueVacancyClosedIfChanged, updateStatusEmittingClosed } from '../enqueueVacancyClosed';

const db = () => ({ query: jest.fn(async () => ({ rows: [{ id: 'evt-1' }] })) });

describe('enqueueVacancyClosedIfChanged (spec 123 T045: emite só quando a vaga PASSOU a CLOSED/DE_BAJA)', () => {
  it.each(['CLOSED', 'DE_BAJA'] as const)('SEARCHING → %s emite vacancy.closed com id, status e instante', async (after) => {
    const d = db();
    await expect(enqueueVacancyClosedIfChanged(d as never, { vacancyId: 'v-1', before: 'SEARCHING', after })).resolves.toBe(true);
    expect(d.query).toHaveBeenCalledTimes(1);
    const [sql, values] = d.query.mock.calls[0] as unknown as [string, unknown[]];
    expect(sql).toMatch(/INSERT INTO domain_events/);
    expect(values[0]).toBe('vacancy.closed');
    const payload = JSON.parse(values[1] as string);
    expect(payload).toMatchObject({ vacancyId: 'v-1', status: after });
    expect(Number.isNaN(Date.parse(payload.closedAt))).toBe(false);
  });

  it.each([
    ['já estava CLOSED', 'CLOSED', 'CLOSED'],
    ['já estava DE_BAJA', 'DE_BAJA', 'DE_BAJA'],
    ['destino não é de fechamento', 'SEARCHING', 'ON_HOLD'],
    ['destino ausente', 'SEARCHING', null],
  ])('não emite: %s', async (_n, before, after) => {
    const d = db();
    await expect(enqueueVacancyClosedIfChanged(d as never, { vacancyId: 'v-1', before, after })).resolves.toBe(false);
    expect(d.query).not.toHaveBeenCalled();
  });

  it('status anterior desconhecido (null) e destino de fechamento: emite (fechar é idempotente na régua)', async () => {
    const d = db();
    await expect(enqueueVacancyClosedIfChanged(d as never, { vacancyId: 'v-1', before: null, after: 'DE_BAJA' })).resolves.toBe(true);
  });

  it('CLOSED → DE_BAJA emite de novo (mudou de status; a R01 já fechada é no-op no consumidor)', async () => {
    const d = db();
    await expect(enqueueVacancyClosedIfChanged(d as never, { vacancyId: 'v-1', before: 'CLOSED', after: 'DE_BAJA' })).resolves.toBe(true);
  });
});

describe('updateStatusEmittingClosed (UPDATE + evento na MESMA transação)', () => {
  function pool(updateRows: unknown[], failOn?: RegExp) {
    const log: string[] = [];
    const client = {
      query: jest.fn(async (sql: string) => {
        log.push(sql.trim().split(/\s+/).slice(0, 3).join(' '));
        if (failOn?.test(sql)) throw new Error('boom');
        if (/INSERT INTO domain_events/.test(sql)) return { rows: [{ id: 'evt-1' }] };
        return { rows: /UPDATE/.test(sql) ? updateRows : [] };
      }),
      release: jest.fn(),
    };
    return { log, client, pool: { connect: async () => client } };
  }

  it('mudou para CLOSED: BEGIN, UPDATE, INSERT do evento, COMMIT (nessa ordem, no mesmo client)', async () => {
    const t = pool([{ status: 'CLOSED', status_before: 'SEARCHING' }]);
    await updateStatusEmittingClosed(t.pool as never, 'v-1', 'UPDATE job_postings SET x = 1 WHERE id = $1', ['v-1']);
    expect(t.log).toEqual(['BEGIN', 'UPDATE job_postings SET', 'INSERT INTO domain_events', 'COMMIT']);
    expect(t.client.release).toHaveBeenCalledTimes(1);
  });

  it('status igual (CLOSED → CLOSED) ou UPDATE sem linha: nenhum evento', async () => {
    for (const rows of [[{ status: 'CLOSED', status_before: 'CLOSED' }], []]) {
      const t = pool(rows);
      await updateStatusEmittingClosed(t.pool as never, 'v-1', 'UPDATE job_postings SET x = 1', []);
      expect(t.log).toEqual(['BEGIN', 'UPDATE job_postings SET', 'COMMIT']);
    }
  });

  it('o INSERT do evento falha: ROLLBACK (o UPDATE não fica sem o evento) e o erro sobe', async () => {
    const t = pool([{ status: 'DE_BAJA', status_before: 'SEARCHING' }], /INSERT INTO domain_events/);
    await expect(updateStatusEmittingClosed(t.pool as never, 'v-1', 'UPDATE job_postings SET x = 1', [])).rejects.toThrow('boom');
    expect(t.log).toEqual(['BEGIN', 'UPDATE job_postings SET', 'INSERT INTO domain_events', 'ROLLBACK']);
    expect(t.client.release).toHaveBeenCalledTimes(1);
  });
});
