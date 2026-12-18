// Régua 01 — convite (spec 123, fonte/ Régua 01, diagrama F1/F2). Máquina pura: sem I/O, sem data atual (usa ctx.now).
import { abVariant } from './abVariant';
import { businessDeadline, nextSendableAt } from './ReguaClock';
import type { Medium, Plan, StepCode, StepSpec, Variant } from './types';

// Minutos a partir do C0 (fonte/ C-L1 +30 min, C-L2 +2 h, C-E +4 h úteis).
const C_L1_AFTER_MIN = 30;
const C_L2_AFTER_MIN = 120;
const C_E_AFTER_MIN = 240;

const MEDIA: Medium[] = ['WHATSAPP', 'EMAIL'];
// Passos que ainda podem ser cancelados: os que não saíram. R e C_L2_YES são respostas, nunca cancelados.
const SEQUENCE: StepCode[] = ['C0', 'C_L1', 'C_L2', 'C_E'];

export type DeclineReason = 'HORARIO' | 'DISTANCIA' | 'PERFIL_PACIENTE' | 'OUTRO';

export type R01Ctx = {
  now: Date;
  tz: string; // fuso do país da vaga (DF-10)
  workerId: string;
  jobPostingId: string;
  priority: string | null; // 'URGENT' = versão urgente, fora do A/B (DF-16)
};

/** Derivado pelo chamador das linhas de regua_steps: `fired` = passos já QUEUED ou SKIPPED. */
export type R01State = { fired: StepCode[]; declined: boolean; ended: boolean };

export type R01Event =
  | { type: 'APPLIED' }
  | { type: 'DECLINED' }
  | { type: 'YES' } // botão "Sim, quero a vaga" do C-L2 (REGUA_YES)
  | { type: 'REASON'; reason: DeclineReason }
  | { type: 'VACANCY_CLOSED' }
  | { type: 'STEP_FIRED'; step: StepCode };

const EMPTY = (): Plan => ({ schedule: [], cancel: [] });

const both = (stepCode: StepCode, variant: Variant, dueAt: Date): StepSpec[] =>
  MEDIA.map((medium) => ({ stepCode, medium, variant, dueAt }));

const pending = (st: R01State, among: StepCode[] = SEQUENCE): StepCode[] =>
  among.filter((c) => !st.fired.includes(c));

/**
 * T0: agenda os 4 passos da sequência nos dois meios. Os horários são todos conhecidos no T0;
 * C-L1/C-L2 fora da janela vão para as 8 h seguintes, C-E conta 4 h só dentro de 8–21 h (DF-10).
 */
export function start(ctx: R01Ctx): Plan {
  const c0 = nextSendableAt(ctx.now, ctx.tz);
  const plus = (min: number) => nextSendableAt(new Date(c0.getTime() + min * 60_000), ctx.tz);
  return {
    schedule: [
      ...both('C0', abVariant(ctx.workerId, ctx.jobPostingId, ctx.priority), c0),
      // A vaga urgente não tem C-L1 urgente na fonte: segue o A/B do par.
      ...both('C_L1', abVariant(ctx.workerId, ctx.jobPostingId, null), plus(C_L1_AFTER_MIN)),
      ...both('C_L2', 'NONE', plus(C_L2_AFTER_MIN)),
      ...both('C_E', 'NONE', businessDeadline(c0, C_E_AFTER_MIN, ctx.tz)),
    ],
    cancel: [],
  };
}

export function on(event: R01Event, st: R01State, ctx: R01Ctx): Plan {
  // Declinou: nenhum passo da R01 sai depois, só o R e o fim dele.
  if (st.ended || (st.declined && event.type !== 'STEP_FIRED')) return EMPTY();
  switch (event.type) {
    case 'APPLIED':
      return { schedule: [], cancel: pending(st), end: 'STOPPED_BY_EVENT' };
    case 'DECLINED':
      return { schedule: both('R', 'NONE', nextSendableAt(ctx.now, ctx.tz)), cancel: pending(st) };
    case 'YES':
      if (st.fired.includes('C_L2_YES')) return EMPTY();
      return {
        schedule: [{ stepCode: 'C_L2_YES', medium: 'WHATSAPP', variant: 'NONE', dueAt: nextSendableAt(ctx.now, ctx.tz) }],
        cancel: [],
      };
    case 'VACANCY_CLOSED':
      if (st.fired.includes('C_E')) return EMPTY();
      // C_E já foi agendado no T0 para as 4 h: reagendar o MESMO (passo, meio) para agora
      // (o repositório precisa mover due_at de passo SCHEDULED; ver "Achados" da T018).
      return {
        schedule: both('C_E', 'NONE', nextSendableAt(ctx.now, ctx.tz)),
        cancel: pending(st, ['C0', 'C_L1', 'C_L2']),
      };
    case 'STEP_FIRED':
      if (event.step === 'C_E') return { schedule: [], cancel: [], end: 'SEQUENCE_FINISHED' };
      if (event.step === 'R') return { schedule: [], cancel: [], end: 'STOPPED_BY_EVENT' };
      return EMPTY(); // C-L2 é envio único: nada depois dele além do C-E já agendado
    case 'REASON':
      return EMPTY(); // a gravação é do caso de uso (invite_decline_reasons)
  }
}

const REASON_BY_KEY: Record<string, DeclineReason> = {
  '1': 'HORARIO', '2': 'DISTANCIA', '3': 'PERFIL_PACIENTE', '4': 'OUTRO',
  REGUA_REASON_HORARIO: 'HORARIO',
  REGUA_REASON_DISTANCIA: 'DISTANCIA',
  REGUA_REASON_PERFIL: 'PERFIL_PACIENTE',
  REGUA_REASON_OUTRO: 'OUTRO',
  HORARIO: 'HORARIO', DISTANCIA: 'DISTANCIA', PERFIL_PACIENTE: 'PERFIL_PACIENTE', OUTRO: 'OUTRO',
};

/** Botão (DF-11), "1".."4" digitado ou categoria do link do e-mail → motivo; outra coisa não é motivo. */
export function declineReasonFrom(input: string): DeclineReason | null {
  return Object.prototype.hasOwnProperty.call(REASON_BY_KEY, input.trim()) ? REASON_BY_KEY[input.trim()] : null;
}
