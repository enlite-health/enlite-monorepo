import { businessDeadline, nextSendableAt } from './ReguaClock';
import type { Medium, Plan, StepCode, StepSpec } from './types';

// Régua 04 · Avaliação e encuadre (fonte/regua-de-comunicacao.md §Régua 04; SUP-2, SUP-20, SUP-21; DF-10, DF-15).
// Domínio puro: sem I/O e sem data atual — o instante vem em ctx.now; os horários livres vêm no evento.

// Tempos em minutos (SUP-2: S2r +4 h úteis; fim 24 h sem escolha; S4 24 h / 15 min antes do encuadre).
export const S2R_BUSINESS_MINUTES = 240;
export const NO_CHOICE_END_MINUTES = 1440;
export const S4_24H_MINUTES = 1440;
export const S4_15M_MINUTES = 15;
/** O texto do S2/S4b lista 3 opções (DF-15): menos que isso não dá mensagem. */
export const SLOTS_OFFERED = 3;

const MEDIA: Medium[] = ['WHATSAPP', 'EMAIL'];
const VALIDATE_SHIFTS = { kind: 'VALIDATE_SHIFTS' } as const;
/** A vaga fechou: nada mais da R04 sai, em qualquer fase (oferta, lembrete do encuadre, reoferta, timers de fim). */
const CANCELLED_ON_STOPPED: StepCode[] = [
  'S0', 'S1B', 'S2', 'S2R', 'S3', 'S4_24H', 'S4_15M', 'S4B', 'S2_END', 'S4B_END', 'S2_RE', 'S3_RE', 'S4_24H_RE', 'S4_15M_RE',
];

/** Derivada pelo chamador dos passos já existentes: onde a candidatura está. */
export type R04Phase = 'S0' | 'IN_DOUBT' | 'OFFERED' | 'CONFIRMED' | 'NO_SHOW' | 'ENDED';
export type R04State = {
  phase: R04Phase;
  /** O S2_RE já existe na instância (SUP-23): a reoferta é uma só; o 2º SLOT_TAKEN só avisa o recrutador. */
  slotReoffered?: boolean;
  /** O S4B já foi oferecido (SUP-23): o 2º no-show encerra sem nova oferta. */
  noShowRescheduled?: boolean;
};

export type R04Ctx = {
  now: Date;
  tz: string;
  /** O recrutador da vaga tem agenda Google ligada (`assignee_uid` em `tactiq_links` linked). SUP-20. */
  hasRecruiterCalendar: boolean;
};

export type Verdict = 'QUALIFIED' | 'IN_DOUBT' | 'NOT_QUALIFIED';
/** Presença medida no Meet. `unidentified` e vazio NÃO são ausência (SUP-21). */
export type Attendance = 'present' | 'absent' | 'unidentified' | null;

export type R04Event =
  | { type: 'VERDICT'; verdict: Verdict; slots: Date[] } // prescreening-service: veredito da análise
  | { type: 'S1B_APPROVED'; slots: Date[] } // recrutador: "Aprovar para encuadre" (S1b)
  | { type: 'SLOT_CHOSEN'; startsAt: Date } // botão do WhatsApp ou link do e-mail; o encuadre já foi criado
  | { type: 'SLOT_TAKEN'; slots: Date[] } // o horário escolhido foi tomado: 3 novos (DF-15)
  | { type: 'ATTENDANCE'; attendance: Attendance; slots: Date[] }
  | { type: 'NO_INTEREST' } // S4b: "Não tenho mais interesse"
  | { type: 'STEP_FIRED'; stepCode: StepCode }
  | { type: 'STOPPED' }; // a vaga fechou ou foi dada de baixa

const NOTHING: Plan = { schedule: [], cancel: [] };

const both = (stepCode: StepCode, dueAt: Date, skipReason?: string): StepSpec[] =>
  MEDIA.map((medium) => ({ stepCode, medium, variant: 'NONE', dueAt, ...(skipReason ? { skipReason } : {}) }));

// Timer de fim: não é mensagem e não respeita a janela de envio (SUP-22: medium TIMER).
const timer = (stepCode: StepCode, dueAt: Date): StepSpec => ({ stepCode, medium: 'TIMER', variant: 'NONE', dueAt });

const plusMinutes = (d: Date, minutes: number): Date => new Date(d.getTime() + minutes * 60_000);

/** Oferece 3 horários (S2, S2_RE ou S4B). Sem agenda ou sem 3 livres: passo nasce SKIPPED e o recrutador agenda à mão (SUP-20). */
function offer(ctx: R04Ctx, slots: Date[], code: 'S2' | 'S2_RE' | 'S4B'): Plan {
  const skipReason = !ctx.hasRecruiterCalendar ? 'NO_RECRUITER_CALENDAR' : slots.length < SLOTS_OFFERED ? 'NO_FREE_SLOTS' : undefined;
  const dueAt = nextSendableAt(ctx.now, ctx.tz);
  // SUP-24: os 3 horários ficam gravados no passo (e no S2R, SUP-38: o e-mail do lembrete repete as datas); sem os 3 (SKIPPED) a coluna fica nula.
  const message = both(code, dueAt, skipReason).map((s) => (skipReason ? s : { ...s, offeredSlots: slots.slice(0, SLOTS_OFFERED) }));
  if (skipReason) return { schedule: message, cancel: [], signal: VALIDATE_SHIFTS };
  const endsAt = plusMinutes(dueAt, NO_CHOICE_END_MINUTES);
  if (code === 'S2') {
    const reminder = businessDeadline(dueAt, S2R_BUSINESS_MINUTES, ctx.tz);
    return { schedule: [...message, ...both('S2R', reminder).map((s) => ({ ...s, offeredSlots: slots.slice(0, SLOTS_OFFERED) })), timer('S2_END', endsAt)], cancel: [] };
  }
  // S2_RE reoferece dentro do prazo original do S2; o S4b abre o prazo próprio de 24 h.
  return { schedule: code === 'S4B' ? [...message, timer('S4B_END', endsAt)] : message, cancel: [] };
}

export function start(ctx: R04Ctx): Plan {
  return { schedule: both('S0', nextSendableAt(ctx.now, ctx.tz)), cancel: [] };
}

function chosen(startsAt: Date, phase: R04Phase, ctx: R04Ctx): Plan {
  const rescheduled = phase === 'NO_SHOW';
  const [s3, s4Day, s4Soon]: StepCode[] = rescheduled ? ['S3_RE', 'S4_24H_RE', 'S4_15M_RE'] : ['S3', 'S4_24H', 'S4_15M'];
  const dayBefore = plusMinutes(startsAt, -S4_24H_MINUTES);
  const soonBefore = plusMinutes(startsAt, -S4_15M_MINUTES);
  return {
    schedule: [
      ...both(s3, nextSendableAt(ctx.now, ctx.tz)),
      // S4 segue o horário do encuadre, não a janela 8–21 h (DF-10). 24 h só se marcado com MAIS de 24 h.
      ...(dayBefore > ctx.now ? both(s4Day, dayBefore) : []),
      ...(soonBefore > ctx.now ? both(s4Soon, soonBefore) : []),
    ],
    cancel: rescheduled ? ['S4B_END'] : ['S2R', 'S2_END'],
  };
}

function attendance(event: Extract<R04Event, { type: 'ATTENDANCE' }>, state: R04State, ctx: R04Ctx): Plan {
  if (event.attendance === 'present') return { schedule: [], cancel: [], end: 'SEQUENCE_FINISHED' };
  if (event.attendance !== 'absent') return NOTHING; // SUP-21: vazio ambíguo não é ausência
  if (state.noShowRescheduled) return { schedule: [], cancel: [], end: 'SEQUENCE_FINISHED' }; // SUP-23: 2º no-show, sem nova oferta
  return { ...offer(ctx, event.slots, 'S4B'), cancel: ['S4_24H', 'S4_15M'] };
}

export function on(event: R04Event, state: R04State, ctx: R04Ctx): Plan {
  const { phase } = state;
  if (event.type === 'STOPPED') return { schedule: [], cancel: CANCELLED_ON_STOPPED, end: 'STOPPED_BY_EVENT' };
  switch (event.type) {
    case 'VERDICT':
      if (phase !== 'S0') return NOTHING;
      if (event.verdict === 'NOT_QUALIFIED') return { schedule: [], cancel: [], end: 'STOPPED_BY_EVENT' };
      if (event.verdict === 'IN_DOUBT') return { schedule: [], cancel: [], signal: VALIDATE_SHIFTS };
      return offer(ctx, event.slots, 'S2');
    case 'S1B_APPROVED':
      return phase === 'IN_DOUBT' ? offer(ctx, event.slots, 'S2') : NOTHING;
    case 'SLOT_CHOSEN':
      return phase === 'OFFERED' || phase === 'NO_SHOW' ? chosen(event.startsAt, phase, ctx) : NOTHING;
    case 'SLOT_TAKEN':
      if (phase !== 'OFFERED' && phase !== 'NO_SHOW') return NOTHING;
      return state.slotReoffered ? { schedule: [], cancel: [], signal: VALIDATE_SHIFTS } : offer(ctx, event.slots, 'S2_RE'); // SUP-23
    case 'ATTENDANCE':
      return phase === 'CONFIRMED' ? attendance(event, state, ctx) : NOTHING;
    case 'NO_INTEREST':
      return phase === 'NO_SHOW' ? { schedule: [], cancel: ['S4B_END'], end: 'STOPPED_BY_EVENT' } : NOTHING;
    case 'STEP_FIRED':
      if (event.stepCode === 'S2_END' && phase === 'OFFERED') return { schedule: [], cancel: [], end: 'SEQUENCE_FINISHED' };
      if (event.stepCode === 'S4B_END' && phase === 'NO_SHOW') return { schedule: [], cancel: [], end: 'SEQUENCE_FINISHED' };
      return NOTHING;
  }
}
