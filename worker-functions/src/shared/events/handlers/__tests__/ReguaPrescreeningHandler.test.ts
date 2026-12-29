import { createReguaPrescreeningHandler } from '../ReguaPrescreeningHandler';

const SLOTS = [new Date('2026-02-02T13:00:00Z'), new Date('2026-02-02T14:00:00Z'), new Date('2026-02-02T15:00:00Z')];
const ev = (type: string, verdict: string | null = null) => ({ type, verdict, workerId: 'w-1', jobPostingId: 'v-1' });

function build(over: { open?: () => Promise<unknown>; handle?: () => Promise<unknown>; slots?: () => Promise<Date[]> } = {}) {
  const calls: string[] = [];
  const open = { execute: jest.fn(async () => { calls.push('open'); return over.open ? over.open() : { opened: true }; }) };
  const handle = { execute: jest.fn(async () => { calls.push('handle'); return over.handle ? over.handle() : { applied: true }; }) };
  const next = { execute: jest.fn(async () => { calls.push('next'); }) };
  const freeSlots = jest.fn(over.slots ?? (async () => SLOTS));
  return { calls, open, handle, next, freeSlots, run: createReguaPrescreeningHandler({ open: open as any, handle: handle as any, next, freeSlots }) };
}

describe('ReguaPrescreeningHandler (eventos do pré-screening → régua, spec 123 T049)', () => {
  it('COMPLETED: a R03 da vaga recebe COMPLETED (vira OK) e DEPOIS a R04 abre (S0)', async () => {
    const t = build();
    await t.run(ev('COMPLETED'));
    expect(t.handle.execute).toHaveBeenCalledWith({ regua: 'R03_PRESCREENING', event: { type: 'COMPLETED' }, workerId: 'w-1', jobPostingId: 'v-1' });
    expect(t.open.execute).toHaveBeenCalledWith({ regua: 'R04_ENCUADRE', workerId: 'w-1', jobPostingId: 'v-1' });
    expect(t.calls).toEqual(['handle', 'open', 'next']);
    expect(t.next.execute).toHaveBeenCalledWith('w-1', 'v-1'); // the pending list does not see this completion yet
    expect(t.freeSlots).not.toHaveBeenCalled();
  });

  it('ANALYZED/QUALIFIED: VERDICT na R04 com os horários livres da vaga', async () => {
    const t = build();
    await t.run(ev('ANALYZED', 'QUALIFIED'));
    expect(t.freeSlots).toHaveBeenCalledWith('v-1');
    expect(t.handle.execute).toHaveBeenCalledTimes(1);
    expect(t.handle.execute).toHaveBeenCalledWith({ regua: 'R04_ENCUADRE', event: { type: 'VERDICT', verdict: 'QUALIFIED', slots: SLOTS }, workerId: 'w-1', jobPostingId: 'v-1' });
    expect(t.open.execute).not.toHaveBeenCalled();
  });

  it.each(['IN_DOUBT', 'NOT_QUALIFIED'])('ANALYZED/%s: VERDICT sem consultar a agenda (não há S2 a oferecer)', async (verdict) => {
    const t = build();
    await t.run(ev('ANALYZED', verdict));
    expect(t.freeSlots).not.toHaveBeenCalled();
    expect(t.handle.execute).toHaveBeenCalledWith({ regua: 'R04_ENCUADRE', event: { type: 'VERDICT', verdict, slots: [] }, workerId: 'w-1', jobPostingId: 'v-1' });
  });

  it.each([
    ['ANALYZED sem veredito', 'ANALYZED', null],
    ['ANALYZED/PENDING', 'ANALYZED', 'PENDING'],
    ['ANALYZED/EXPIRED', 'ANALYZED', 'EXPIRED'],
    ['INITIATED', 'INITIATED', null],
    ['IN_PROGRESS', 'IN_PROGRESS', null],
    ['EXPIRED', 'EXPIRED', 'EXPIRED'],
  ])('%s: não toca a régua', async (_n, type, verdict) => {
    const t = build();
    await t.run(ev(type, verdict));
    expect(t.handle.execute).not.toHaveBeenCalled();
    expect(t.open.execute).not.toHaveBeenCalled();
    expect(t.freeSlots).not.toHaveBeenCalled();
  });

  it('WITHDRAWN: a prestadora desistiu do questionário → a R03 da vaga recebe STOPPED (para os lembretes); a R04 não abre', async () => {
    const t = build();
    await t.run(ev('WITHDRAWN'));
    expect(t.handle.execute).toHaveBeenCalledTimes(1);
    expect(t.handle.execute).toHaveBeenCalledWith({ regua: 'R03_PRESCREENING', event: { type: 'STOPPED' }, workerId: 'w-1', jobPostingId: 'v-1' });
    expect(t.next.execute).toHaveBeenCalledWith('w-1', 'v-1');
    expect(t.open.execute).not.toHaveBeenCalled();
    expect(t.freeSlots).not.toHaveBeenCalled();
  });

  it('falha ao fechar a R03 sobe e a R04 não abre (o evento é retentado inteiro)', async () => {
    const t = build({ handle: async () => { throw new Error('régua fora'); } });
    await expect(t.run(ev('COMPLETED'))).rejects.toThrow('régua fora');
    expect(t.open.execute).not.toHaveBeenCalled();
  });

  it('agenda indisponível no QUALIFIED sobe e a R04 não recebe veredito sem horários', async () => {
    const t = build({ slots: async () => { throw new Error('agenda fora'); } });
    await expect(t.run(ev('ANALYZED', 'QUALIFIED'))).rejects.toThrow('agenda fora');
    expect(t.handle.execute).not.toHaveBeenCalled();
  });
});
