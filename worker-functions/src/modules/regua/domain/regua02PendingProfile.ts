import { nextSendableAt } from './ReguaClock';
import { ApplicationCreatedPayload, Medium, Plan, StepCode, StepSpec, Variant } from './types';

// Régua 02 · Cadastro pendente (fonte/ linhas 403-720; spec 123 DF-1, DF-10, SUP-3). Máquina pura: sem I/O, sem
// data atual (o instante vem em `ctx.now`). Uma instância por AT (não por vaga): vale para todas as vagas.

// Tempos da fonte/ em minutos (T1 imediato; T1b +30 min; T2 +4 h; T3 +24 h; F 24 h após a ligação).
const T1B_MIN = 30;
const T2_MIN = 4 * 60;
const T3_MIN = 24 * 60;
const F_AFTER_CALL_MIN = 24 * 60;
// SUP-3: sem "Ligação feita" o F sai T3 + 48 h (24 h para ligar + 24 h sem retorno), senão o AT fica preso em Iniciados.
const F_CEILING_MIN = 48 * 60;

const MEDIUMS: Medium[] = ['WHATSAPP', 'EMAIL'];
const ALL_CODES: StepCode[] = ['T1', 'T1B', 'T2', 'T3', 'F'];
const addMin = (d: Date, min: number): Date => new Date(d.getTime() + min * 60_000);

export type R02StartCtx = { now: Date; tz: string; vacancyCount: number };
export type R02Ctx = { now: Date; tz: string };
/** Estado reconstruído pelo caso de uso a partir dos passos da instância. */
export type R02State = { t3DueAt: Date; fDueAt: Date | null };

export type R02Event =
  | { type: 'APPLICATION_ADDED'; vacancyId: string } // nova postulação com a régua aberta
  | { type: 'T3_DUE' } // venceu o T3: o recrutador deve ligar
  | { type: 'CALL_DONE' } // botão "Ligação feita" no card
  | { type: 'F_SENT' } // o F saiu: fim da sequência
  | { type: 'REGISTRATION_COMPLETED' }; // worker.registration_completed

/**
 * Gateway do diagrama F3: cadastro completo vai direto à R03; incompleto abre a R02. Candidatura que nasce de um card movido no
 * Kanban não abre régua (`null`): quem agiu foi a operação, e o prestador não pode receber lembrete de um passo que não começou.
 */
export function routeOnApplication(input: {
  registrationComplete: boolean;
  source: ApplicationCreatedPayload['source'];
}): 'R02_PENDING_PROFILE' | 'R03_PRESCREENING' | null {
  if (input.source === 'kanban') return null;
  return input.registrationComplete ? 'R03_PRESCREENING' : 'R02_PENDING_PROFILE';
}

const sends = (stepCode: StepCode, variant: Variant, dueAt: Date): StepSpec[] =>
  MEDIUMS.map((medium) => ({ stepCode, medium, variant, dueAt }));

export function start(ctx: R02StartCtx): Plan {
  const t1At = nextSendableAt(ctx.now, ctx.tz); // DF-10: fora de 8-21 h vai para as 8 h seguintes
  return {
    schedule: [
      ...sends('T1', ctx.vacancyCount >= 2 ? 'MULTI' : 'NONE', t1At),
      ...sends('T1B', 'NONE', nextSendableAt(addMin(t1At, T1B_MIN), ctx.tz)),
      ...sends('T2', 'NONE', nextSendableAt(addMin(t1At, T2_MIN), ctx.tz)),
      // T3 não envia ao AT: o passo só dispara o sinal "Ligar" (SUP-22: medium TIMER).
      { stepCode: 'T3', medium: 'TIMER', variant: 'NONE', dueAt: addMin(t1At, T3_MIN) },
    ],
    cancel: [],
  };
}

export function on(event: R02Event, state: R02State, ctx: R02Ctx): Plan {
  switch (event.type) {
    case 'APPLICATION_ADDED':
      return { schedule: [], cancel: [] }; // entra na lista de vagas, sem reiniciar e sem mensagem nova
    case 'T3_DUE':
      return {
        schedule: sends('F', 'NONE', nextSendableAt(addMin(state.t3DueAt, F_CEILING_MIN), ctx.tz)),
        cancel: [],
        signal: { kind: 'CALL_PROFILE' },
      };
    case 'CALL_DONE': {
      const fAt = nextSendableAt(addMin(ctx.now, F_AFTER_CALL_MIN), ctx.tz);
      // Contrato com o repositório: reagendar F ainda SCHEDULED atualiza o due_at (só adianta, nunca passa do teto).
      if (state.fDueAt && fAt >= state.fDueAt) return { schedule: [], cancel: [] };
      return { schedule: sends('F', 'NONE', fAt), cancel: [] };
    }
    case 'F_SENT':
      return { schedule: [], cancel: [], end: 'SEQUENCE_FINISHED' };
    case 'REGISTRATION_COMPLETED':
      return { schedule: [], cancel: [...ALL_CODES], end: 'STOPPED_BY_EVENT' };
  }
}
