import {
  R02State, routeOnApplication, start, on,
} from '../regua02PendingProfile';
import { StepSpec } from '../types';

const AR = 'America/Argentina/Buenos_Aires';
// 2026-12-17 12:00 em Buenos Aires (UTC-3); janela de envio 8-21 h (DF-10).
const NOW = new Date('2026-12-17T15:00:00Z');
const T3_DUE = new Date('2026-12-18T15:00:00Z'); // T3 = T1 + 24 h
const F_CEILING = new Date('2026-12-20T15:00:00Z'); // SUP-3: T3 + 48 h
const mk = (code: StepSpec['stepCode'], medium: StepSpec['medium'], variant: StepSpec['variant'], dueAt: string): StepSpec =>
  ({ stepCode: code, medium, variant, dueAt: new Date(dueAt) });
const both = (code: StepSpec['stepCode'], variant: StepSpec['variant'], dueAt: string): StepSpec[] =>
  [mk(code, 'WHATSAPP', variant, dueAt), mk(code, 'EMAIL', variant, dueAt)];
const byCode = (steps: StepSpec[], code: string) => steps.filter((s) => s.stepCode === code);
const state = (over: Partial<R02State> = {}): R02State => ({ t3DueAt: T3_DUE, fDueAt: null, ...over });

describe('Régua 02 — entrada (diagrama F3)', () => {
  it('E035: postulação vinda de Invitados com cadastro incompleto entra na R02', () => {
    expect(routeOnApplication({ registrationComplete: false, source: 'invite' })).toBe('R02_PENDING_PROFILE');
  });
  it('E036: postulou sozinho pelo portal com cadastro incompleto entra na R02', () => {
    expect(routeOnApplication({ registrationComplete: false, source: 'portal' })).toBe('R02_PENDING_PROFILE');
  });
  it('E037: cadastro completo vai direto para a R03, sem R02', () => {
    expect(routeOnApplication({ registrationComplete: true, source: 'invite' })).toBe('R03_PRESCREENING');
    expect(routeOnApplication({ registrationComplete: true, source: 'portal' })).toBe('R03_PRESCREENING');
  });
  it.each([true, false])('movida no Kanban pela operação (cadastro completo: %s) não entra em régua nenhuma', (registrationComplete) => {
    expect(routeOnApplication({ registrationComplete, source: 'kanban' })).toBeNull();
  });
});

describe('Régua 02 — start', () => {
  it('E038/E039: T1 de 1 vaga sai imediato em WhatsApp e e-mail, variante NONE', () => {
    const t1 = byCode(start({ now: NOW, tz: AR, vacancyCount: 1 }).schedule, 'T1');
    expect(t1).toEqual(both('T1', 'NONE', '2026-12-17T15:00:00Z'));
  });
  it('E040/E041: T1 de 2+ vagas sai em WhatsApp e e-mail, variante MULTI', () => {
    const t1 = byCode(start({ now: NOW, tz: AR, vacancyCount: 2 }).schedule, 'T1');
    expect(t1).toEqual(both('T1', 'MULTI', '2026-12-17T15:00:00Z'));
    expect(byCode(start({ now: NOW, tz: AR, vacancyCount: 5 }).schedule, 'T1').every((s) => s.variant === 'MULTI')).toBe(true);
  });
  it('E043/E044: T1b sai 30 min depois do T1, em WhatsApp e e-mail', () => {
    expect(byCode(start({ now: NOW, tz: AR, vacancyCount: 1 }).schedule, 'T1B'))
      .toEqual(both('T1B', 'NONE', '2026-12-17T15:30:00Z'));
  });
  it('E045/E046: T2 do recrutador sai 4 h depois do T1, em WhatsApp e e-mail', () => {
    expect(byCode(start({ now: NOW, tz: AR, vacancyCount: 1 }).schedule, 'T2'))
      .toEqual(both('T2', 'NONE', '2026-12-17T19:00:00Z'));
  });
  it('E047: T3 é agendado 24 h depois do T1 (vira o sinal "Ligar", sem mensagem ao AT)', () => {
    const plan = start({ now: NOW, tz: AR, vacancyCount: 1 });
    expect(byCode(plan.schedule, 'T3')).toEqual([mk('T3', 'TIMER', 'NONE', '2026-12-18T15:00:00Z')]);
    expect(plan.signal).toBeUndefined();
  });
  it('start não agenda o F: ele nasce do T3 (SUP-3)', () => {
    expect(byCode(start({ now: NOW, tz: AR, vacancyCount: 1 }).schedule, 'F')).toEqual([]);
  });
  it('DF-10: início às 23:00 AR leva o T1 para as 8 h e o T1b 30 min depois do T1', () => {
    const plan = start({ now: new Date('2026-12-18T02:00:00Z'), tz: AR, vacancyCount: 1 });
    expect(byCode(plan.schedule, 'T1')[0].dueAt).toEqual(new Date('2026-12-18T11:00:00Z'));
    expect(byCode(plan.schedule, 'T1B')[0].dueAt).toEqual(new Date('2026-12-18T11:30:00Z'));
  });
  it('DF-10: T1b que cairia às 21:00 AR vai para as 8 h do dia seguinte', () => {
    const plan = start({ now: new Date('2026-12-17T23:30:00Z'), tz: AR, vacancyCount: 1 }); // 20:30 AR
    expect(byCode(plan.schedule, 'T1')[0].dueAt).toEqual(new Date('2026-12-17T23:30:00Z'));
    expect(byCode(plan.schedule, 'T1B')[0].dueAt).toEqual(new Date('2026-12-18T11:00:00Z'));
  });
});

describe('Régua 02 — eventos', () => {
  it('E042: nova postulação com R02 aberta entra na lista sem reiniciar e sem mensagem', () => {
    const plan = on({ type: 'APPLICATION_ADDED', vacancyId: 'v2' }, state(), { now: new Date('2026-12-17T16:00:00Z'), tz: AR });
    expect(plan).toEqual({ schedule: [], cancel: [] });
  });
  it('E047: T3 vencido abre o sinal "Ligar" (CALL_PROFILE) no card', () => {
    const plan = on({ type: 'T3_DUE' }, state(), { now: T3_DUE, tz: AR });
    expect(plan.signal).toEqual({ kind: 'CALL_PROFILE' });
    expect(plan.end).toBeUndefined();
  });
  it('E052: sem "Ligação feita", F sai no teto de T3 + 48 h (SUP-3)', () => {
    const plan = on({ type: 'T3_DUE' }, state(), { now: T3_DUE, tz: AR });
    expect(plan.schedule).toEqual(both('F', 'NONE', F_CEILING.toISOString()));
  });
  it('E048: "Ligação feita" agenda F 24 h depois, antes do teto', () => {
    const f = new Date('2026-12-18T20:00:00Z'); // 17:00 AR
    const plan = on({ type: 'CALL_DONE' }, state({ fDueAt: F_CEILING }), { now: f, tz: AR });
    expect(plan.schedule).toEqual(both('F', 'NONE', '2026-12-19T20:00:00Z'));
    expect(plan.cancel).toEqual([]);
  });
  it('E048: F de 24 h que cairia às 21:30 AR vai para as 8 h seguintes (DF-10)', () => {
    const plan = on({ type: 'CALL_DONE' }, state({ fDueAt: F_CEILING }), { now: new Date('2026-12-19T00:30:00Z'), tz: AR });
    expect(plan.schedule).toEqual(both('F', 'NONE', '2026-12-20T11:00:00Z'));
  });
  it('E052: "Ligação feita" tardia não adia o F além do teto de 48 h', () => {
    const plan = on({ type: 'CALL_DONE' }, state({ fDueAt: F_CEILING }), { now: new Date('2026-12-19T18:00:00Z'), tz: AR });
    expect(plan).toEqual({ schedule: [], cancel: [] });
  });
  it('E050/E051: F enviado encerra a instância por SEQUENCE_FINISHED', () => {
    expect(on({ type: 'F_SENT' }, state({ fDueAt: F_CEILING }), { now: F_CEILING, tz: AR }))
      .toEqual({ schedule: [], cancel: [], end: 'SEQUENCE_FINISHED' });
  });
  it('E049: cadastro completo encerra a R02 por STOPPED_BY_EVENT e cancela todos os passos pendentes', () => {
    const plan = on({ type: 'REGISTRATION_COMPLETED' }, state(), { now: new Date('2026-12-17T17:00:00Z'), tz: AR });
    expect(plan.end).toBe('STOPPED_BY_EVENT');
    expect(plan.schedule).toEqual([]);
    expect([...plan.cancel].sort()).toEqual(['F', 'T1', 'T1B', 'T2', 'T3']);
  });
});
