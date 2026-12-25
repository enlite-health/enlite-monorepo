// T057 (spec 123, DF-15, SUP-20): provedor dos horários do encuadre — 3 primeiros livres do recrutador da vaga nos próximos 3 dias úteis
// e a reserva (createEvent). A agenda e o serviço de eventos são dublês; o banco é um fake que responde às 2 consultas do provedor.
import { createReguaSlotsProvider } from '../ReguaSlotsProvider';
import { EnquadreWorkerNotAvailableError } from '@modules/matching/application/EnquadreEventErrors';

const JOB = 'job-qa-1';
const WORKER = 'worker-qa-1';
const HOST = { host_id: 'host-qa-1', host_email: 'recrutador.qa@example.test', assignee_uid: 'uid-recrutador-qa', country: 'AR' };
const T0 = new Date('2026-12-17T15:00:00Z'); // quinta, 12:00 em Buenos Aires (UTC-3)
const ba = (iso: string): Date => new Date(`${iso}-03:00`);

function setup(opts: { host?: typeof HOST | null; held?: { starts_at: Date; ends_at: Date }[]; now?: Date; createFails?: Error } = {}) {
  const asked: string[] = [];
  const free: Record<string, string[]> = {
    '2026-12-18': ['09:00', '09:30', '10:00'], '2026-12-21': ['09:00', '09:30'], '2026-12-22': ['09:00'], '2026-12-23': ['09:00'],
    '2026-12-28': ['09:00'], '2026-12-29': ['09:00'], '2026-12-30': ['09:00'],
  };
  const created: { vacancyId: string; input: Record<string, unknown>; actor: Record<string, unknown> }[] = [];
  const enquadre = {
    async listHostFreeSlots(_v: string, _h: string, date: string) { asked.push(date); return free[date] ?? []; },
    async createEvent(vacancyId: string, input: Record<string, unknown>, actor: Record<string, unknown>) {
      if (opts.createFails) throw opts.createFails;
      created.push({ vacancyId, input, actor });
      return {} as never;
    },
  };
  const db = {
    async query(sql: string) {
      if (sql.includes('FROM job_postings')) return { rows: opts.host === null ? [{ ...HOST, host_id: null, host_email: null }] : [opts.host ?? HOST] };
      if (sql.includes('FROM enquadre_events')) return { rows: opts.held ?? [] };
      throw new Error(`consulta inesperada: ${sql.slice(0, 40)}`);
    },
  };
  const slots = createReguaSlotsProvider({ db: db as never, enquadre: enquadre as never, clock: { now: () => opts.now ?? T0 } });
  return { slots, asked, created, free };
}

describe('ReguaSlotsProvider.freeSlots', () => {
  it('3 primeiros livres do recrutador a partir de amanhã, de 60 min e sem se sobrepor entre si (DF-15)', async () => {
    const e = setup();
    // grade de 30 min: 09:30 sobrepõe o 09:00 já oferecido e fica de fora; o 3º horário vem do dia útil seguinte
    expect(await e.slots.freeSlots(JOB)).toEqual([ba('2026-12-18T09:00'), ba('2026-12-18T10:00'), ba('2026-12-21T09:00')]);
    expect(e.asked).toEqual(['2026-12-18', '2026-12-21']); // parou ao completar 3: não consulta o 3º dia útil
  });

  it('pula sábado e domingo e olha no máximo 3 dias úteis (o 4º dia útil com horário não entra)', async () => {
    const e = setup({ now: new Date('2026-12-18T15:00:00Z') }); // sexta
    e.free['2026-12-21'] = [];
    e.free['2026-12-22'] = [];
    e.free['2026-12-23'] = ['09:00', '09:30'];
    e.free['2026-12-24'] = ['09:00'];
    expect(await e.slots.freeSlots(JOB)).toEqual([ba('2026-12-23T09:00')]); // 09:30 sobrepõe o 09:00
    expect(e.asked).toEqual(['2026-12-21', '2026-12-22', '2026-12-23']);
  });

  it('um horário que já é de outro evento do recrutador não é oferecido', async () => {
    const e = setup({ held: [{ starts_at: ba('2026-12-18T09:30'), ends_at: ba('2026-12-18T10:30') }] });
    e.free['2026-12-18'] = ['09:00', '09:30', '10:00', '10:30', '11:00'];
    // 09:00, 09:30 e 10:00 sobrepõem o evento 09:30–10:30; o 11:00 sobrepõe o 10:30 já oferecido
    expect(await e.slots.freeSlots(JOB)).toEqual([ba('2026-12-18T10:30'), ba('2026-12-21T09:00'), ba('2026-12-22T09:00')]);
  });

  it('vaga sem recrutador com agenda (SUP-20): lista vazia e nenhuma consulta de agenda', async () => {
    const e = setup({ host: null });
    expect(await e.slots.freeSlots(JOB)).toEqual([]);
    expect(e.asked).toEqual([]);
  });
});

describe('ReguaSlotsProvider.book', () => {
  it('horário livre: cria o evento com o prestador, 60 min, hora de parede do país da vaga (Meet vem do serviço)', async () => {
    const e = setup();
    expect(await e.slots.book({ jobPostingId: JOB, workerId: WORKER, startsAt: ba('2026-12-21T09:00') })).toBe('BOOKED');
    expect(e.created).toEqual([{
      vacancyId: JOB,
      input: { hostId: HOST.host_id, startsAt: '2026-12-21T09:00', durationMinutes: 60, workerIds: [WORKER] },
      actor: { uid: HOST.assignee_uid, cells: null },
    }]);
  });

  it('horário que já virou evento do recrutador: TAKEN e nenhum evento criado', async () => {
    const e = setup({ held: [{ starts_at: ba('2026-12-21T09:00'), ends_at: ba('2026-12-21T10:00') }] });
    expect(await e.slots.book({ jobPostingId: JOB, workerId: WORKER, startsAt: ba('2026-12-21T09:00') })).toBe('TAKEN');
    expect(e.created).toHaveLength(0);
  });

  it('horário que a agenda não lista mais como livre: TAKEN', async () => {
    const e = setup();
    expect(await e.slots.book({ jobPostingId: JOB, workerId: WORKER, startsAt: ba('2026-12-22T14:00') })).toBe('TAKEN');
    expect(e.created).toHaveLength(0);
  });

  it('sem recrutador com agenda: TAKEN (a máquina cai em NO_RECRUITER_CALENDAR + VALIDATE_SHIFTS)', async () => {
    const e = setup({ host: null });
    expect(await e.slots.book({ jobPostingId: JOB, workerId: WORKER, startsAt: ba('2026-12-21T09:00') })).toBe('TAKEN');
    expect(e.created).toHaveLength(0);
  });

  it('erro do serviço de eventos sobe (não vira TAKEN)', async () => {
    const boom = new EnquadreWorkerNotAvailableError();
    const e = setup({ createFails: boom });
    await expect(e.slots.book({ jobPostingId: JOB, workerId: WORKER, startsAt: ba('2026-12-21T09:00') })).rejects.toBe(boom);
  });
});
