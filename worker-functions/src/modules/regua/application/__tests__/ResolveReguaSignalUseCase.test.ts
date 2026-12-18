// T061 (spec 123, DF-14): resolver o sinal do recrutador no Kanban. Dublês das portas; sem banco, sem Nest.
import { ResolveReguaSignalUseCase } from '../ResolveReguaSignalUseCase';
import type { ReguaSignalRow, ReguaSignalStore, SignalResolution } from '../signalPorts';

const T0 = new Date('2026-12-17T15:00:00Z');
const SLOTS = [new Date('2026-12-18T12:00:00Z'), new Date('2026-12-18T13:00:00Z'), new Date('2026-12-18T14:00:00Z')];

const signal = (over: Partial<ReguaSignalRow> = {}): ReguaSignalRow => ({
  id: 'sig-qa-1', instanceId: 'inst-qa-1', workerId: 'worker-qa-1', jobPostingId: 'job-qa-1',
  kind: 'VALIDATE_SHIFTS', openedAt: T0, resolvedAt: null, ...over,
});

class FakeStore implements ReguaSignalStore {
  resolved: Array<{ id: string; resolution: SignalResolution }> = [];
  reopened: string[] = [];
  constructor(public row: ReguaSignalRow | null) {}
  async listOpenForVacancy(): Promise<ReguaSignalRow[]> { return []; }
  async findForVacancy(id: string, vacancyId: string): Promise<ReguaSignalRow | null> {
    return this.row && this.row.id === id && (this.row.jobPostingId === vacancyId || this.row.jobPostingId === null) ? this.row : null;
  }
  async resolve(id: string, resolution: SignalResolution): Promise<boolean> {
    if (this.row?.resolvedAt) return false;
    this.resolved.push({ id, resolution });
    return true;
  }
  async reopen(id: string): Promise<void> { this.reopened.push(id); }
}

function build(row: ReguaSignalRow | null, opts: { fail?: boolean; slots?: Date[] } = {}) {
  const store = new FakeStore(row);
  const events: unknown[] = [];
  const order: string[] = [];
  const execute = async (input: unknown) => {
    order.push(store.resolved.length ? 'event-after-claim' : 'event-before-claim');
    if (opts.fail) throw new Error('scheduler down');
    events.push(input);
    return { applied: true };
  };
  const uc = new ResolveReguaSignalUseCase({ signals: store, events: { execute }, freeSlots: async () => opts.slots ?? SLOTS });
  return { uc, store, events, order };
}

describe('ResolveReguaSignalUseCase', () => {
  it('CALL_DONE em CALL_PROFILE entrega "Ligação feita" à R02 do AT (agenda o F) e fecha o sinal', async () => {
    const { uc, store, events } = build(signal({ kind: 'CALL_PROFILE', jobPostingId: null }));
    const out = await uc.execute({ vacancyId: 'job-qa-1', signalId: 'sig-qa-1', resolution: 'CALL_DONE' });
    expect(out).toEqual({ status: 'RESOLVED' });
    expect(events).toEqual([{ regua: 'R02_PENDING_PROFILE', event: { type: 'CALL_DONE' }, workerId: 'worker-qa-1', jobPostingId: null }]);
    expect(store.resolved).toEqual([{ id: 'sig-qa-1', resolution: 'CALL_DONE' }]);
  });

  it('CALL_DONE em CALL_PRESCREENING só fecha o sinal: a R03 não tem passo que dependa da ligação', async () => {
    const { uc, store, events } = build(signal({ kind: 'CALL_PRESCREENING' }));
    expect((await uc.execute({ vacancyId: 'job-qa-1', signalId: 'sig-qa-1', resolution: 'CALL_DONE' })).status).toBe('RESOLVED');
    expect(events).toEqual([]);
    expect(store.resolved).toHaveLength(1);
  });

  it('APPROVED em VALIDATE_SHIFTS entrega S1B_APPROVED à R04 com os 3 horários livres da vaga', async () => {
    const { uc, events } = build(signal());
    expect((await uc.execute({ vacancyId: 'job-qa-1', signalId: 'sig-qa-1', resolution: 'APPROVED' })).status).toBe('RESOLVED');
    expect(events).toEqual([{ regua: 'R04_ENCUADRE', event: { type: 'S1B_APPROVED', slots: SLOTS }, workerId: 'worker-qa-1', jobPostingId: 'job-qa-1' }]);
  });

  it('o sinal é fechado ANTES do evento: sem horário, o S2 pulado abre um sinal novo e este não o engole', async () => {
    const { uc, order } = build(signal());
    await uc.execute({ vacancyId: 'job-qa-1', signalId: 'sig-qa-1', resolution: 'APPROVED' });
    expect(order).toEqual(['event-after-claim']);
  });

  it('DISMISSED só fecha o sinal, sem evento', async () => {
    const { uc, store, events } = build(signal({ kind: 'MANUAL_OUT_OF_RADIUS' }));
    expect((await uc.execute({ vacancyId: 'job-qa-1', signalId: 'sig-qa-1', resolution: 'DISMISSED' })).status).toBe('RESOLVED');
    expect(events).toEqual([]);
    expect(store.resolved).toEqual([{ id: 'sig-qa-1', resolution: 'DISMISSED' }]);
  });

  it('2ª resolução do mesmo sinal → ALREADY_RESOLVED, sem evento novo', async () => {
    const { uc, events } = build(signal({ kind: 'CALL_PROFILE', jobPostingId: null, resolvedAt: T0, }));
    expect(await uc.execute({ vacancyId: 'job-qa-1', signalId: 'sig-qa-1', resolution: 'CALL_DONE' })).toEqual({ status: 'ALREADY_RESOLVED' });
    expect(events).toEqual([]);
  });

  it('corrida: outro pedido fechou entre a leitura e a gravação → ALREADY_RESOLVED, sem evento', async () => {
    const { uc, store, events } = build(signal({ kind: 'CALL_PROFILE', jobPostingId: null }));
    store.resolve = async () => false;
    expect(await uc.execute({ vacancyId: 'job-qa-1', signalId: 'sig-qa-1', resolution: 'CALL_DONE' })).toEqual({ status: 'ALREADY_RESOLVED' });
    expect(events).toEqual([]);
  });

  it('sinal que não é desta vaga (ou não existe) → NOT_FOUND, sem efeito', async () => {
    const { uc, store, events } = build(signal());
    expect(await uc.execute({ vacancyId: 'outra-vaga', signalId: 'sig-qa-1', resolution: 'DISMISSED' })).toEqual({ status: 'NOT_FOUND' });
    expect(await uc.execute({ vacancyId: 'job-qa-1', signalId: 'nao-existe', resolution: 'DISMISSED' })).toEqual({ status: 'NOT_FOUND' });
    expect(store.resolved).toEqual([]);
    expect(events).toEqual([]);
  });

  it('resolução que o sinal não aceita (APPROVED em CALL_PROFILE) → INVALID_RESOLUTION, sinal intacto', async () => {
    const { uc, store, events } = build(signal({ kind: 'CALL_PROFILE', jobPostingId: null }));
    expect(await uc.execute({ vacancyId: 'job-qa-1', signalId: 'sig-qa-1', resolution: 'APPROVED' })).toEqual({ status: 'INVALID_RESOLUTION' });
    expect(store.resolved).toEqual([]);
    expect(events).toEqual([]);
  });

  it('o evento falha → reabre o sinal (o recrutador não perde a tarefa) e propaga o erro', async () => {
    const { uc, store } = build(signal({ kind: 'CALL_PROFILE', jobPostingId: null }), { fail: true });
    await expect(uc.execute({ vacancyId: 'job-qa-1', signalId: 'sig-qa-1', resolution: 'CALL_DONE' })).rejects.toThrow('scheduler down');
    expect(store.reopened).toEqual(['sig-qa-1']);
  });
});
