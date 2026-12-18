import { createReguaPresenceHandler } from '../ReguaPresenceHandler';

const SLOTS = [new Date('2026-02-02T13:00:00Z'), new Date('2026-02-02T14:00:00Z'), new Date('2026-02-02T15:00:00Z')];
const ev = (attendance: 'present' | 'absent' | 'unidentified' | null) => ({ attendance, workerId: 'w-1', jobPostingId: 'v-1' });

function build() {
  const handle = { execute: jest.fn(async () => ({ applied: true })) };
  const freeSlots = jest.fn(async () => SLOTS);
  return { handle, freeSlots, run: createReguaPresenceHandler({ handle: handle as any, freeSlots }) };
}

describe('ReguaPresenceHandler (presença do enquadre → R04, spec 123 T051)', () => {
  it('present: ATTENDANCE present, sem pedir horários (a R04 termina)', async () => {
    const t = build();
    await t.run(ev('present'));
    expect(t.handle.execute).toHaveBeenCalledWith({ regua: 'R04_ENCUADRE', event: { type: 'ATTENDANCE', attendance: 'present', slots: [] }, workerId: 'w-1', jobPostingId: 'v-1' });
    expect(t.freeSlots).not.toHaveBeenCalled();
  });

  it('absent: ATTENDANCE absent com os horários livres da vaga (S4b)', async () => {
    const t = build();
    await t.run(ev('absent'));
    expect(t.freeSlots).toHaveBeenCalledWith('v-1');
    expect(t.handle.execute).toHaveBeenCalledWith({ regua: 'R04_ENCUADRE', event: { type: 'ATTENDANCE', attendance: 'absent', slots: SLOTS }, workerId: 'w-1', jobPostingId: 'v-1' });
  });

  it.each([['unidentified' as const], [null]])('SUP-21: %s não pede horários e não vira ausência', async (attendance) => {
    const t = build();
    await t.run(ev(attendance));
    expect(t.freeSlots).not.toHaveBeenCalled();
    expect(t.handle.execute).toHaveBeenCalledWith({ regua: 'R04_ENCUADRE', event: { type: 'ATTENDANCE', attendance, slots: [] }, workerId: 'w-1', jobPostingId: 'v-1' });
  });
});
