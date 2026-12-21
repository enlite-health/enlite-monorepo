import { nextSendableAt } from './ReguaClock';
import type { Medium, Plan, StepCode, StepSpec, Variant } from './types';

// Régua 03 · Pré-screening (fonte/regua-de-comunicacao.md §Régua 03; DF-1: onde o diagrama diverge, vale a fonte).
// Domínio puro: sem I/O e sem data atual — o instante vem em ctx.now.

// Tempos em minutos a partir de T0 (postulação concluída o cadastro).
export const P_L1_MINUTES = 30;
export const P_L2_MINUTES = 180;
export const P_L3_MINUTES = 1440;
export const P_L4_MINUTES = 4320;
export const P_E_MINUTES = 5760;
// Timers de borda do diagrama F4 (só no diagrama, sem conflito com a fonte).
const CONTACT_SIGNAL_MINUTES = 24 * 60;
const BLOCKED_SIGNAL_MINUTES = 48 * 60;

const MEDIA: Medium[] = ['WHATSAPP', 'EMAIL'];
// O que a conclusão do questionário cancela (E071): os lembretes, o encerramento e os timers de sinal.
const CANCELLED_ON_COMPLETED: StepCode[] = ['P_L1', 'P_L2', 'P_L3', 'P_L4', 'P_E', 'P_SIG_24H', 'P_SIG_48H'];
// Desistiu do questionário ou foi rejeitado: nada mais da régua sai, nem o P0 atrasado nem o OK.
const CANCELLED_ON_STOPPED: StepCode[] = ['P0', 'OK', ...CANCELLED_ON_COMPLETED];

export type R03Ctx = {
  now: Date;
  tz: string;
  /** O AT tem a Régua 02 aberta: a pendência de documento já é tratada lá. */
  r02Open: boolean;
  /** Falta documento/item além do questionário: o P-L3 de WhatsApp vira variante B. */
  pendingItem: boolean;
};
export type R03State = { completed: boolean };
export type R03Event =
  | { type: 'COMPLETED' } // prescreening-service: questionário concluído
  | { type: 'STOPPED' } // a candidatura saiu do funil: desistência (WITHDRAWN) ou rejeição à mão
  | { type: 'STEP_FIRED'; stepCode: StepCode }; // a aplicação avisa que o passo venceu/foi enviado

const NOTHING: Plan = { schedule: [], cancel: [] };

const at = (ctx: R03Ctx, minutes: number): Date =>
  nextSendableAt(new Date(ctx.now.getTime() + minutes * 60_000), ctx.tz); // DF-10: fora de 8–21 h vai para as 8 h seguintes

const message = (ctx: R03Ctx, stepCode: StepCode, minutes: number, variant: Variant = 'NONE', media: Medium[] = MEDIA): StepSpec[] =>
  media.map((medium) => ({ stepCode, medium, variant, dueAt: at(ctx, minutes) }));

// Passo-sinal: não é mensagem e não respeita a janela de envio (SUP-22: medium TIMER).
const signalTimer = (ctx: R03Ctx, stepCode: StepCode, minutes: number): StepSpec => ({
  stepCode, medium: 'TIMER', variant: 'NONE', dueAt: new Date(ctx.now.getTime() + minutes * 60_000),
});

/** P-L3 WhatsApp: A (falta só o questionário) ou B (falta documento). B não sai com a Régua 02 aberta (E061). */
function pL3WhatsApp(ctx: R03Ctx): StepSpec[] {
  if (!ctx.pendingItem) return message(ctx, 'P_L3', P_L3_MINUTES, 'A', ['WHATSAPP']);
  if (ctx.r02Open) return [];
  return message(ctx, 'P_L3', P_L3_MINUTES, 'B', ['WHATSAPP']);
}

export function start(ctx: R03Ctx): Plan {
  return {
    cancel: [],
    schedule: [
      ...message(ctx, 'P0', 0),
      ...message(ctx, 'P_L1', P_L1_MINUTES),
      ...message(ctx, 'P_L2', P_L2_MINUTES),
      ...pL3WhatsApp(ctx),
      ...message(ctx, 'P_L3', P_L3_MINUTES, 'NONE', ['EMAIL']),
      ...message(ctx, 'P_L4', P_L4_MINUTES),
      ...message(ctx, 'P_E', P_E_MINUTES),
      signalTimer(ctx, 'P_SIG_24H', CONTACT_SIGNAL_MINUTES),
      signalTimer(ctx, 'P_SIG_48H', BLOCKED_SIGNAL_MINUTES),
    ],
  };
}

export function on(event: R03Event, state: R03State, ctx: R03Ctx): Plan {
  if (event.type === 'STOPPED') return { schedule: [], cancel: CANCELLED_ON_STOPPED, end: 'STOPPED_BY_EVENT' };
  if (event.type === 'COMPLETED') {
    if (state.completed) return NOTHING;
    // Sem `end`: a instância segue aberta até o OK sair (FireStep só envia com a instância aberta).
    return { schedule: message(ctx, 'OK', 0), cancel: CANCELLED_ON_COMPLETED };
  }
  switch (event.stepCode) {
    case 'P_SIG_24H': return { schedule: [], cancel: [], signal: { kind: 'CALL_PRESCREENING' } };
    case 'P_SIG_48H': return { schedule: [], cancel: [], signal: { kind: 'BLOCKED_PRESCREENING' } };
    case 'P_E':
    case 'OK': return { schedule: [], cancel: [], end: 'SEQUENCE_FINISHED' };
    default: return NOTHING;
  }
}
