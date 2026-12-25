import { start, on } from '../regua03Prescreening';
import type { R03Ctx } from '../regua03Prescreening';
import type { Plan, StepCode, Medium, StepSpec } from '../types';

// Instantes UTC explícitos (AR = UTC-3, sem horário de verão): 15:00Z = 12:00 em Buenos Aires.
const TZ = 'America/Argentina/Buenos_Aires';
const T0 = new Date('2026-12-14T15:00:00Z');
const MIN = 60_000;
const ctx = (over: Partial<R03Ctx> = {}): R03Ctx => ({
  now: T0, tz: TZ, r02Open: false, pendingItem: false, ...over,
});
const find = (plan: Plan, code: StepCode, medium?: Medium): StepSpec | undefined =>
  plan.schedule.find((s) => s.stepCode === code && (medium === undefined || s.medium === medium));
const minutesAfter = (s: StepSpec | undefined, from: Date = T0): number | undefined =>
  s && (s.dueAt.getTime() - from.getTime()) / MIN;

describe('regua03Prescreening — start', () => {
  it('E053 P0 WhatsApp sai na hora (T0)', () => {
    const s = find(start(ctx()), 'P0', 'WHATSAPP');
    expect(s).toBeDefined();
    expect(minutesAfter(s)).toBe(0);
    expect(s?.variant).toBe('NONE');
  });

  it('E054 P0 e-mail sai na hora (T0)', () => {
    expect(minutesAfter(find(start(ctx()), 'P0', 'EMAIL'))).toBe(0);
  });

  it('E055 P-L1 WhatsApp em +30 min', () => {
    expect(minutesAfter(find(start(ctx()), 'P_L1', 'WHATSAPP'))).toBe(30);
  });

  it('E056 P-L1 e-mail em +30 min', () => {
    expect(minutesAfter(find(start(ctx()), 'P_L1', 'EMAIL'))).toBe(30);
  });

  it('E057 P-L2 WhatsApp em +3 h (vale a fonte, não o +2 h do diagrama)', () => {
    expect(minutesAfter(find(start(ctx()), 'P_L2', 'WHATSAPP'))).toBe(180);
  });

  it('E058 P-L2 e-mail em +3 h', () => {
    expect(minutesAfter(find(start(ctx()), 'P_L2', 'EMAIL'))).toBe(180);
  });

  it('E059 P-L3 variante A (só falta o questionário) WhatsApp em +24 h', () => {
    const s = find(start(ctx({ pendingItem: false })), 'P_L3', 'WHATSAPP');
    expect(minutesAfter(s)).toBe(1440);
    expect(s?.variant).toBe('A');
  });

  it('E060 P-L3 variante B (falta documento) WhatsApp em +24 h com a Régua 02 fechada', () => {
    const s = find(start(ctx({ pendingItem: true, r02Open: false })), 'P_L3', 'WHATSAPP');
    expect(minutesAfter(s)).toBe(1440);
    expect(s?.variant).toBe('B');
    // e o único P-L3 de WhatsApp do plano (sem A ao lado); o e-mail segue
    expect(start(ctx({ pendingItem: true, r02Open: false })).schedule.filter((x) => x.stepCode === 'P_L3' && x.medium === 'WHATSAPP')).toHaveLength(1);
  });

  it('E061 P-L3 variante B NÃO sai com a Régua 02 aberta (nem vira A: o documento falta)', () => {
    const plan = start(ctx({ pendingItem: true, r02Open: true }));
    expect(find(plan, 'P_L3', 'WHATSAPP')).toBeUndefined();
    expect(find(plan, 'P_L3', 'EMAIL')).toBeDefined(); // o reforço por e-mail segue
    // nada de P-L3 WhatsApp (nem A, nem B) e o resto da R03 segue nos 2 meios
    expect(plan.schedule.filter((s) => s.stepCode === 'P_L3').map((s) => s.medium)).toEqual(['EMAIL']);
    for (const code of ['P0', 'P_L1', 'P_L2', 'P_L4', 'P_E'] as const) {
      expect(plan.schedule.filter((s) => s.stepCode === code).map((s) => s.medium).sort()).toEqual(['EMAIL', 'WHATSAPP']);
    }
  });

  it('E061 variante A não é suprimida pela Régua 02 aberta', () => {
    const s = find(start(ctx({ pendingItem: false, r02Open: true })), 'P_L3', 'WHATSAPP');
    expect(s?.variant).toBe('A');
  });

  it('E062 P-L3 e-mail (reforço) em +24 h', () => {
    expect(minutesAfter(find(start(ctx()), 'P_L3', 'EMAIL'))).toBe(1440);
  });

  it('E063 P-L4 WhatsApp em +72 h', () => {
    expect(minutesAfter(find(start(ctx()), 'P_L4', 'WHATSAPP'))).toBe(4320);
  });

  it('E064 P-L4 e-mail em +72 h', () => {
    expect(minutesAfter(find(start(ctx()), 'P_L4', 'EMAIL'))).toBe(4320);
  });

  it('E065 P-E WhatsApp em +4 dias', () => {
    expect(minutesAfter(find(start(ctx()), 'P_E', 'WHATSAPP'))).toBe(5760);
  });

  it('E066 P-E e-mail em +4 dias', () => {
    expect(minutesAfter(find(start(ctx()), 'P_E', 'EMAIL'))).toBe(5760);
  });

  it('E067 timer de +24 h agendado para o sinal "Contato do recrutador"', () => {
    expect(minutesAfter(find(start(ctx()), 'P_SIG_24H'))).toBe(1440);
    expect(find(start(ctx()), 'P_SIG_24H')?.medium).toBe('TIMER'); // SUP-22
  });

  it('E068 timer de +48 h agendado para o sinal "Bloqueados"', () => {
    expect(minutesAfter(find(start(ctx()), 'P_SIG_48H'))).toBe(2880);
    expect(find(start(ctx()), 'P_SIG_48H')?.medium).toBe('TIMER'); // SUP-22
  });

  it('DF-10 passo que cai fora de 8–21 h vai para as 8 h seguintes; o sinal não é mensagem e não é empurrado', () => {
    const night = new Date('2026-12-15T01:30:00Z'); // 22:30 em Buenos Aires
    const plan = start(ctx({ now: night }));
    const eightNextDay = new Date('2026-12-15T11:00:00Z'); // 08:00 AR
    expect(find(plan, 'P0', 'WHATSAPP')?.dueAt).toEqual(eightNextDay);
    expect(find(plan, 'P_L1', 'EMAIL')?.dueAt).toEqual(eightNextDay); // 23:00 AR
    expect(find(plan, 'P_SIG_24H')?.dueAt).toEqual(new Date('2026-12-16T01:30:00Z'));
  });
});

describe('regua03Prescreening — on', () => {
  it('E069 concluiu o questionário → OK por WhatsApp', () => {
    const plan = on({ type: 'COMPLETED' }, { completed: false }, ctx());
    expect(minutesAfter(find(plan, 'OK', 'WHATSAPP'))).toBe(0);
  });

  it('E070 concluiu o questionário → OK por e-mail', () => {
    const plan = on({ type: 'COMPLETED' }, { completed: false }, ctx());
    expect(minutesAfter(find(plan, 'OK', 'EMAIL'))).toBe(0);
  });

  it('E071 concluir cancela todos os P-L, o P-E e os timers de sinal pendentes (e não encerra antes do OK sair)', () => {
    const plan = on({ type: 'COMPLETED' }, { completed: false }, ctx());
    expect([...plan.cancel].sort()).toEqual(
      ['P_E', 'P_L1', 'P_L2', 'P_L3', 'P_L4', 'P_SIG_24H', 'P_SIG_48H'].sort(),
    );
    expect(plan.end).toBeUndefined();
  });

  it('desistiu ou foi rejeitado (STOPPED) → cancela todo passo pendente, OK inclusive, e encerra a régua', () => {
    const plan = on({ type: 'STOPPED' }, { completed: false }, ctx());
    expect([...plan.cancel].sort()).toEqual(
      ['OK', 'P0', 'P_E', 'P_L1', 'P_L2', 'P_L3', 'P_L4', 'P_SIG_24H', 'P_SIG_48H'].sort(),
    );
    expect(plan.schedule).toEqual([]);
    expect(plan.end).toBe('STOPPED_BY_EVENT');
  });

  it('E071 COMPLETED repetido não reenvia o OK', () => {
    expect(on({ type: 'COMPLETED' }, { completed: true }, ctx())).toEqual({ schedule: [], cancel: [] });
  });

  it('E067 timer +24 h dispara → sinal CALL_PRESCREENING', () => {
    const plan = on({ type: 'STEP_FIRED', stepCode: 'P_SIG_24H' }, { completed: false }, ctx());
    expect(plan.signal).toEqual({ kind: 'CALL_PRESCREENING' });
  });

  it('E068 timer +48 h dispara → sinal BLOCKED_PRESCREENING', () => {
    const plan = on({ type: 'STEP_FIRED', stepCode: 'P_SIG_48H' }, { completed: false }, ctx());
    expect(plan.signal).toEqual({ kind: 'BLOCKED_PRESCREENING' });
  });

  it('P-E enviado → régua termina por sequência concluída', () => {
    const plan = on({ type: 'STEP_FIRED', stepCode: 'P_E' }, { completed: false }, ctx());
    expect(plan.end).toBe('SEQUENCE_FINISHED');
  });

  it('OK enviado → régua termina por sequência concluída', () => {
    const plan = on({ type: 'STEP_FIRED', stepCode: 'OK' }, { completed: true }, ctx());
    expect(plan.end).toBe('SEQUENCE_FINISHED');
  });

  it('passo comum enviado (P-L2) não muda nada', () => {
    expect(on({ type: 'STEP_FIRED', stepCode: 'P_L2' }, { completed: false }, ctx())).toEqual({ schedule: [], cancel: [] });
  });
});
