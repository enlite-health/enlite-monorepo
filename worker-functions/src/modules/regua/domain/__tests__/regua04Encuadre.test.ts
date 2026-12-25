import { start, on } from '../regua04Encuadre';
import type { R04Ctx, R04State, R04Phase } from '../regua04Encuadre';
import type { Plan, StepCode, Medium, StepSpec } from '../types';

// Instantes UTC explícitos (AR = UTC-3, sem horário de verão): 15:00Z = 12:00 em Buenos Aires (segunda).
const TZ = 'America/Argentina/Buenos_Aires';
const T0 = new Date('2026-12-14T15:00:00Z');
const MIN = 60_000;
const HOUR = 60 * MIN;
const ctx = (over: Partial<R04Ctx> = {}): R04Ctx => ({ now: T0, tz: TZ, hasRecruiterCalendar: true, ...over });
const st = (phase: R04Phase, over: Partial<R04State> = {}): R04State => ({ phase, ...over });
const SLOTS = [
  new Date('2026-12-15T13:00:00Z'),
  new Date('2026-12-15T14:00:00Z'),
  new Date('2026-12-15T15:00:00Z'),
];
const find = (plan: Plan, code: StepCode, medium?: Medium): StepSpec | undefined =>
  plan.schedule.find((s) => s.stepCode === code && (medium === undefined || s.medium === medium));
const minutesAfter = (s: StepSpec | undefined, from: Date = T0): number | undefined =>
  s && (s.dueAt.getTime() - from.getTime()) / MIN;
const codes = (plan: Plan): string[] => plan.schedule.map((s) => `${s.stepCode}/${s.medium}`).sort();
const NOTHING: Plan = { schedule: [], cancel: [] };

const verdict = (v: 'QUALIFIED' | 'IN_DOUBT' | 'NOT_QUALIFIED', c: R04Ctx = ctx(), slots: Date[] = SLOTS): Plan =>
  on({ type: 'VERDICT', verdict: v, slots }, st('S0'), c);

describe('regua04Encuadre — S0 e veredito', () => {
  it('E072 S0 WhatsApp sai na hora ao concluir o pré-screening', () => {
    const s = find(start(ctx()), 'S0', 'WHATSAPP');
    expect(minutesAfter(s)).toBe(0);
    expect(s?.variant).toBe('NONE');
  });

  it('E073 S0 e-mail sai na hora ao concluir o pré-screening', () => {
    expect(minutesAfter(find(start(ctx()), 'S0', 'EMAIL'))).toBe(0);
  });

  it('DF-10 S0 fora de 8–21 h vai para as 8 h seguintes', () => {
    const night = new Date('2026-12-15T01:30:00Z'); // 22:30 AR
    const plan = start(ctx({ now: night }));
    expect(find(plan, 'S0', 'WHATSAPP')?.dueAt).toEqual(new Date('2026-12-15T11:00:00Z'));
  });

  it('E074 veredito QUALIFIED → agenda o S2 (convite com 3 horários)', () => {
    const plan = verdict('QUALIFIED');
    expect(codes(plan)).toEqual(expect.arrayContaining(['S2/WHATSAPP', 'S2/EMAIL']));
    expect(plan.signal).toBeUndefined();
  });

  it('E075 veredito IN_DOUBT → sinal VALIDATE_SHIFTS (S1b) e nenhum S2', () => {
    const plan = verdict('IN_DOUBT');
    expect(plan.signal).toEqual({ kind: 'VALIDATE_SHIFTS' });
    expect(find(plan, 'S2')).toBeUndefined();
    expect(plan.end).toBeUndefined();
  });

  it('E076 S1b "Aprovar para encuadre" (S1B_APPROVED) → agenda o S2', () => {
    const plan = on({ type: 'S1B_APPROVED', slots: SLOTS }, st('IN_DOUBT'), ctx());
    expect(find(plan, 'S2', 'WHATSAPP')).toBeDefined();
    expect(find(plan, 'S2', 'EMAIL')).toBeDefined();
  });

  it('E077 veredito NOT_QUALIFIED → fim sem mensagem', () => {
    const plan = verdict('NOT_QUALIFIED');
    expect(plan.schedule).toEqual([]);
    expect(plan.end).toBe('STOPPED_BY_EVENT');
  });

  it('veredito repetido (fora da fase S0) não reabre nada', () => {
    expect(on({ type: 'VERDICT', verdict: 'QUALIFIED', slots: SLOTS }, st('OFFERED'), ctx())).toEqual(NOTHING);
  });
});

describe('regua04Encuadre — S2, S2r e fim sem escolha', () => {
  it('E078 S2 WhatsApp sai na hora com os 3 horários recebidos', () => {
    const s = find(verdict('QUALIFIED'), 'S2', 'WHATSAPP');
    expect(minutesAfter(s)).toBe(0);
  });

  it('E078 sem 3 horários livres o S2 não sai: SKIPPED/NO_FREE_SLOTS e sinal ao recrutador', () => {
    const plan = verdict('QUALIFIED', ctx(), SLOTS.slice(0, 2));
    expect(find(plan, 'S2', 'WHATSAPP')?.skipReason).toBe('NO_FREE_SLOTS');
    expect(find(plan, 'S2', 'EMAIL')?.skipReason).toBe('NO_FREE_SLOTS');
    expect(plan.signal).toEqual({ kind: 'VALIDATE_SHIFTS' });
    expect(find(plan, 'S2R')).toBeUndefined();
    expect(find(plan, 'S2_END')).toBeUndefined();
  });

  it('E079 S2 e-mail sai na hora (link de agendamento)', () => {
    expect(minutesAfter(find(verdict('QUALIFIED'), 'S2', 'EMAIL'))).toBe(0);
  });

  it('SUP-20 recrutador da vaga sem agenda Google → S2 SKIPPED/NO_RECRUITER_CALENDAR + sinal VALIDATE_SHIFTS', () => {
    const plan = verdict('QUALIFIED', ctx({ hasRecruiterCalendar: false }), []);
    expect(find(plan, 'S2', 'WHATSAPP')?.skipReason).toBe('NO_RECRUITER_CALENDAR');
    expect(find(plan, 'S2', 'EMAIL')?.skipReason).toBe('NO_RECRUITER_CALENDAR');
    expect(plan.signal).toEqual({ kind: 'VALIDATE_SHIFTS' });
    expect(plan.end).toBeUndefined();
  });

  it('SUP-20 S1b aprovado sem agenda também vira SKIPPED/NO_RECRUITER_CALENDAR', () => {
    const plan = on({ type: 'S1B_APPROVED', slots: [] }, st('IN_DOUBT'), ctx({ hasRecruiterCalendar: false }));
    expect(find(plan, 'S2', 'WHATSAPP')?.skipReason).toBe('NO_RECRUITER_CALENDAR');
    expect(plan.signal).toEqual({ kind: 'VALIDATE_SHIFTS' });
  });

  it('E080 S2r WhatsApp sai +4 h úteis depois do S2 (SUP-2)', () => {
    expect(minutesAfter(find(verdict('QUALIFIED'), 'S2R', 'WHATSAPP'))).toBe(240);
  });

  it('E081 S2r e-mail sai +4 h úteis depois do S2 (SUP-2)', () => {
    expect(minutesAfter(find(verdict('QUALIFIED'), 'S2R', 'EMAIL'))).toBe(240);
  });

  it('E080 S2r conta 4 h só dentro de 8–21 h (S2 às 18 h AR → S2r às 9 h do dia seguinte)', () => {
    const plan = verdict('QUALIFIED', ctx({ now: new Date('2026-12-14T21:00:00Z') })); // 18:00 AR
    expect(find(plan, 'S2R', 'WHATSAPP')?.dueAt).toEqual(new Date('2026-12-15T12:00:00Z')); // 09:00 AR
  });

  it('E097 S2 sem escolha em 24 h: o timer de fim fica agendado +24 h depois do S2', () => {
    expect(minutesAfter(find(verdict('QUALIFIED'), 'S2_END'))).toBe(1440);
    expect(find(verdict('QUALIFIED'), 'S2_END')?.medium).toBe('TIMER'); // SUP-22
  });

  it('E097 o timer de 24 h vence sem escolha → fim da candidatura', () => {
    const plan = on({ type: 'STEP_FIRED', stepCode: 'S2_END' }, st('OFFERED'), ctx());
    expect(plan.end).toBe('SEQUENCE_FINISHED');
  });

  it('E097 timer de 24 h que vence depois da escolha não encerra', () => {
    expect(on({ type: 'STEP_FIRED', stepCode: 'S2_END' }, st('CONFIRMED'), ctx())).toEqual(NOTHING);
  });
});

describe('regua04Encuadre — escolha do horário (S3 + S4)', () => {
  const START_50H = new Date(T0.getTime() + 50 * HOUR); // 2026-12-16T17:00Z = 14:00 AR
  const chosen = (startsAt: Date, phase: R04Phase = 'OFFERED', c: R04Ctx = ctx()): Plan =>
    on({ type: 'SLOT_CHOSEN', startsAt }, st(phase), c);

  it('E082 escolha por botão (SLOT_CHOSEN) agenda o S3 WhatsApp na hora', () => {
    expect(minutesAfter(find(chosen(START_50H), 'S3', 'WHATSAPP'))).toBe(0);
  });

  it('E083 escolha pelo link do e-mail (mesmo SLOT_CHOSEN) agenda o S3 e-mail na hora', () => {
    expect(minutesAfter(find(chosen(START_50H), 'S3', 'EMAIL'))).toBe(0);
  });

  it('E082 escolher cancela o S2r e o timer de 24 h sem escolha', () => {
    expect([...chosen(START_50H).cancel].sort()).toEqual(['S2R', 'S2_END']);
  });

  it('E085 S3 WhatsApp: confirmação sem esperar o encuadre', () => {
    expect(find(chosen(START_50H), 'S3', 'WHATSAPP')?.stepCode).toBe('S3');
  });

  it('E086 S3 e-mail: confirmação sem esperar o encuadre', () => {
    expect(find(chosen(START_50H), 'S3', 'EMAIL')?.stepCode).toBe('S3');
  });

  it('DF-10 S3 escolhido às 22:30 AR sai às 8 h seguintes', () => {
    const night = new Date('2026-12-15T01:30:00Z');
    const plan = chosen(new Date(night.getTime() + 40 * HOUR), 'OFFERED', ctx({ now: night }));
    expect(find(plan, 'S3', 'WHATSAPP')?.dueAt).toEqual(new Date('2026-12-15T11:00:00Z'));
  });

  it('E087 S4 24 h antes WhatsApp, no horário do encuadre −24 h (encuadre a 50 h)', () => {
    expect(minutesAfter(find(chosen(START_50H), 'S4_24H', 'WHATSAPP'))).toBe(26 * 60);
  });

  it('E088 S4 24 h antes e-mail, no horário do encuadre −24 h (encuadre a 50 h)', () => {
    expect(find(chosen(START_50H), 'S4_24H', 'EMAIL')?.dueAt).toEqual(new Date(START_50H.getTime() - 24 * HOUR));
  });

  it('E087 o S4 24 h NÃO é empurrado para a janela 8–21 h (segue o horário do encuadre, DF-10)', () => {
    // encuadre às 06:00 AR (09:00Z) → o lembrete de 24 h cai às 06:00 AR do dia anterior
    const startsAt = new Date('2026-12-17T09:00:00Z');
    expect(find(chosen(startsAt), 'S4_24H', 'WHATSAPP')?.dueAt).toEqual(new Date('2026-12-16T09:00:00Z'));
  });

  it('E089 S4 24 h NÃO sai se o encuadre foi marcado com menos de 24 h (a 10 h)', () => {
    const plan = chosen(new Date(T0.getTime() + 10 * HOUR));
    expect(find(plan, 'S4_24H')).toBeUndefined();
    expect(find(plan, 'S4_15M', 'WHATSAPP')).toBeDefined(); // o de 15 min continua
  });

  it('E089 encuadre a exatamente 24 h: "mais de 24 h" não vale, sem S4 24 h', () => {
    expect(find(chosen(new Date(T0.getTime() + 24 * HOUR)), 'S4_24H')).toBeUndefined();
  });

  it('E090 S4 15 min antes WhatsApp, no horário do encuadre −15 min', () => {
    expect(find(chosen(START_50H), 'S4_15M', 'WHATSAPP')?.dueAt).toEqual(new Date(START_50H.getTime() - 15 * MIN));
  });

  it('E091 S4 15 min antes e-mail, no horário do encuadre −15 min', () => {
    expect(find(chosen(START_50H), 'S4_15M', 'EMAIL')?.dueAt).toEqual(new Date(START_50H.getTime() - 15 * MIN));
  });

  it('E091 encuadre a menos de 15 min: o lembrete de 15 min já passou e não sai', () => {
    expect(find(chosen(new Date(T0.getTime() + 10 * MIN)), 'S4_15M')).toBeUndefined();
  });

  it('E084 horário já tomado (SLOT_TAKEN) → responde com 3 novos horários (novo S2)', () => {
    const plan = on({ type: 'SLOT_TAKEN', slots: SLOTS }, st('OFFERED'), ctx());
    expect(codes(plan)).toEqual(['S2_RE/EMAIL', 'S2_RE/WHATSAPP']);
    expect(minutesAfter(find(plan, 'S2_RE', 'WHATSAPP'))).toBe(0);
    expect(plan.end).toBeUndefined();
  });

  it('E084 horário tomado sem 3 novos livres → SKIPPED/NO_FREE_SLOTS e sinal', () => {
    const plan = on({ type: 'SLOT_TAKEN', slots: [] }, st('OFFERED'), ctx());
    expect(find(plan, 'S2_RE', 'WHATSAPP')?.skipReason).toBe('NO_FREE_SLOTS');
    expect(plan.signal).toEqual({ kind: 'VALIDATE_SHIFTS' });
  });

  it('escolha repetida depois de confirmada não duplica S3/S4', () => {
    expect(chosen(START_50H, 'CONFIRMED')).toEqual(NOTHING);
  });
});

describe('regua04Encuadre — comparecimento, S4b e fim', () => {
  const att = (attendance: 'present' | 'absent' | 'unidentified' | null, c: R04Ctx = ctx(), slots: Date[] = SLOTS): Plan =>
    on({ type: 'ATTENDANCE', attendance, slots }, st('CONFIRMED'), c);

  it('E092 não compareceu (attendance=absent) → S4b WhatsApp com 3 novos horários, na hora', () => {
    expect(minutesAfter(find(att('absent'), 'S4B', 'WHATSAPP'))).toBe(0);
  });

  it('E093 não compareceu (attendance=absent) → S4b e-mail', () => {
    expect(minutesAfter(find(att('absent'), 'S4B', 'EMAIL'))).toBe(0);
  });

  it('E092 S4b cancela os lembretes S4 que ainda não saíram', () => {
    expect([...att('absent').cancel].sort()).toEqual(['S4_15M', 'S4_24H']);
  });

  it('SUP-21 attendance=unidentified NÃO é ausência: nada de S4b', () => {
    expect(att('unidentified')).toEqual(NOTHING);
  });

  it('SUP-21 attendance ainda vazio (null) NÃO é ausência: nada de S4b', () => {
    expect(att(null)).toEqual(NOTHING);
  });

  it('SUP-20 S4b sem agenda do recrutador → SKIPPED/NO_RECRUITER_CALENDAR + sinal VALIDATE_SHIFTS', () => {
    const plan = att('absent', ctx({ hasRecruiterCalendar: false }), []);
    expect(find(plan, 'S4B', 'WHATSAPP')?.skipReason).toBe('NO_RECRUITER_CALENDAR');
    expect(plan.signal).toEqual({ kind: 'VALIDATE_SHIFTS' });
    expect(find(plan, 'S4B_END')).toBeUndefined();
  });

  it('E095 S4b agenda o timer de 24 h sem resposta', () => {
    expect(minutesAfter(find(att('absent'), 'S4B_END'))).toBe(1440);
    expect(find(att('absent'), 'S4B_END')?.medium).toBe('TIMER'); // SUP-22
  });

  it('E095 S4b sem resposta em 24 h → fim da candidatura', () => {
    const plan = on({ type: 'STEP_FIRED', stepCode: 'S4B_END' }, st('NO_SHOW'), ctx());
    expect(plan.end).toBe('SEQUENCE_FINISHED');
  });

  it('E094 S4b escolhe horário → S3 + S4 de novo (códigos de reagendamento) e cancela o timer de 24 h', () => {
    const startsAt = new Date(T0.getTime() + 50 * HOUR);
    const plan = on({ type: 'SLOT_CHOSEN', startsAt }, st('NO_SHOW'), ctx());
    expect(codes(plan)).toEqual([
      'S3_RE/EMAIL', 'S3_RE/WHATSAPP', 'S4_15M_RE/EMAIL', 'S4_15M_RE/WHATSAPP', 'S4_24H_RE/EMAIL', 'S4_24H_RE/WHATSAPP',
    ]);
    expect(plan.cancel).toEqual(['S4B_END']);
  });

  it('E094 S4b escolhe com menos de 24 h → sem S4 24 h de reagendamento', () => {
    const plan = on({ type: 'SLOT_CHOSEN', startsAt: new Date(T0.getTime() + 10 * HOUR) }, st('NO_SHOW'), ctx());
    expect(find(plan, 'S4_24H_RE')).toBeUndefined();
    expect(find(plan, 'S3_RE', 'WHATSAPP')).toBeDefined();
  });

  it('E096 S4b "Não tenho mais interesse" → fim da candidatura', () => {
    const plan = on({ type: 'NO_INTEREST' }, st('NO_SHOW'), ctx());
    expect(plan.end).toBe('STOPPED_BY_EVENT');
    expect(plan.cancel).toEqual(['S4B_END']);
  });

  it('E096 "Não tenho mais interesse" fora do S4b é ignorado', () => {
    expect(on({ type: 'NO_INTEREST' }, st('CONFIRMED'), ctx())).toEqual(NOTHING);
  });

  it('E098 compareceu (attendance=present) → encuadre realizado, fim do recorte', () => {
    const plan = att('present');
    expect(plan.end).toBe('SEQUENCE_FINISHED');
    expect(plan.schedule).toEqual([]);
  });
});

describe('regua04Encuadre — horários oferecidos (SUP-24) e reoferta única (SUP-23)', () => {
  it('SUP-24 S2, S2_RE e S4B levam os 3 horários oferecidos, nos dois meios', () => {
    const s2 = verdict('QUALIFIED');
    const s2re = on({ type: 'SLOT_TAKEN', slots: SLOTS }, st('OFFERED'), ctx());
    const s4b = on({ type: 'ATTENDANCE', attendance: 'absent', slots: SLOTS }, st('CONFIRMED'), ctx());
    for (const [plan, code] of [[s2, 'S2'], [s2re, 'S2_RE'], [s4b, 'S4B']] as const) {
      expect(find(plan, code, 'WHATSAPP')?.offeredSlots).toEqual(SLOTS);
      expect(find(plan, code, 'EMAIL')?.offeredSlots).toEqual(SLOTS);
    }
  });

  it('SUP-24 passo que nasce SKIPPED não grava horários (cardinalidade 3 ou nada)', () => {
    const plan = verdict('QUALIFIED', ctx(), SLOTS.slice(0, 2));
    expect(find(plan, 'S2', 'WHATSAPP')?.offeredSlots).toBeUndefined();
  });

  it('SUP-38 E081 o S2R leva os mesmos 3 horários do S2, nos dois meios (o e-mail do S2r pede {data_n}/{hora_n})', () => {
    const plan = verdict('QUALIFIED');
    expect(find(plan, 'S2R', 'WHATSAPP')?.offeredSlots).toEqual(SLOTS);
    expect(find(plan, 'S2R', 'EMAIL')?.offeredSlots).toEqual(SLOTS);
  });

  it('SUP-24 passo que não oferece horário não leva offeredSlots (S0)', () => {
    expect(find(start(ctx()), 'S0', 'WHATSAPP')?.offeredSlots).toBeUndefined();
  });

  it('SUP-23 2º SLOT_TAKEN depois do S2_RE → sem mensagem, só o sinal VALIDATE_SHIFTS', () => {
    const plan = on({ type: 'SLOT_TAKEN', slots: SLOTS }, st('OFFERED', { slotReoffered: true }), ctx());
    expect(plan).toEqual({ schedule: [], cancel: [], signal: { kind: 'VALIDATE_SHIFTS' } });
  });

  it('SUP-23 2º no-show depois do reagendamento → fim SEQUENCE_FINISHED, sem nova oferta', () => {
    const plan = on({ type: 'ATTENDANCE', attendance: 'absent', slots: SLOTS }, st('CONFIRMED', { noShowRescheduled: true }), ctx());
    expect(plan).toEqual({ schedule: [], cancel: [], end: 'SEQUENCE_FINISHED' });
  });
});

describe('regua04Encuadre — vaga fechada (STOPPED)', () => {
  const R04_CODES: StepCode[] = ['S0', 'S1B', 'S2', 'S2R', 'S3', 'S4_24H', 'S4_15M', 'S4B', 'S2_END', 'S4B_END', 'S2_RE', 'S3_RE', 'S4_24H_RE', 'S4_15M_RE'];

  it.each<R04Phase>(['S0', 'IN_DOUBT', 'OFFERED', 'CONFIRMED', 'NO_SHOW'])('em %s → cancela todo passo pendente da R04 e encerra a régua', (phase) => {
    const plan = on({ type: 'STOPPED' }, { phase }, ctx());
    expect([...plan.cancel].sort()).toEqual([...R04_CODES].sort());
    expect(plan.schedule).toEqual([]);
    expect(plan.end).toBe('STOPPED_BY_EVENT');
  });
});
