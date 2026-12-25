// Portas da resposta do prestador à régua (spec 123 DF-11/DF-12). Só tipos do domínio: nenhum import de infraestrutura.
import type { ReguaInstanceRow } from './ports';
import type { StepCode } from '../domain/types';

/** O que chegou do WhatsApp, já sem o prefixo `whatsapp:` no telefone. */
export type ReguaReplyInput = { phone: string; buttonPayload: string; body: string; originalSid: string };

/** CONSUMED = a régua tratou a resposta (nada vai à Luz/Chatwoot, DF-12); NOT_MINE = segue o caminho de sempre. */
export type ReguaReplyOutcome = 'CONSUMED' | 'NOT_MINE';

/** Passo de WhatsApp da régua que a resposta aponta. */
export type ReguaStepRef = { stepId: string; instanceId: string; stepCode: StepCode };

export interface ReguaReplyLocator {
  /** Caminho principal (DF-11): `OriginalRepliedMessageSid` → `messaging_outbox.twilio_sid` → `regua_steps.outbox_id`. */
  bySid(twilioSid: string): Promise<ReguaStepRef | null>;
  /** Fallback: passos de WhatsApp QUEUED das instâncias ABERTAS do telefone, a instância mais recente primeiro. */
  awaitingByPhone(phone: string): Promise<ReguaStepRef[]>;
  /** Botões do template com que o passo saiu (`message_templates.buttons`): o texto que chega pela Luz é o título, sem payload. */
  buttonsOf(stepId: string): Promise<{ label: string; payload: string }[]>;
}

/** DECLINED = a candidatura foi a REJECTED agora; NOT_INVITED = ela não estava INVITED (já declinou, avançou ou não existe). */
export type DeclineResult = 'DECLINED' | 'NOT_INVITED';

export interface InviteDecliner {
  /** INVITED → REJECTED com `WORKER_DECLINED` pela trilha existente (SUP-16). */
  decline(workerId: string, jobPostingId: string): Promise<DeclineResult>;
}

/** Escolha de horário da R04 (T057: `ChooseEncuadreSlotUseCase`). Sem ela ligada, a escolha não é consumida. */
export interface SlotChoice {
  /** true = havia oferta aberta e a escolha foi tratada (reservou ou reofereceu); false = nada a escolher (já confirmou, encerrou, sem oferta). */
  pick(instance: ReguaInstanceRow, choice: 1 | 2 | 3): Promise<boolean>;
  /** Link do e-mail: reserva que QUEBRA cai na saída do horário tomado (3 novos ou o sinal). FAILED = nada reservado. */
  pickOrReoffer(instance: ReguaInstanceRow, choice: 1 | 2 | 3): Promise<'DONE' | 'NOTHING' | 'FAILED'>;
}

/** Agenda do recrutador da vaga (DF-15): quem oferece os 3 horários e quem cria o evento com Meet. */
export interface EncuadreSlots {
  /** Os 3 primeiros horários livres do recrutador (`assignee_uid`) nos próximos 3 dias úteis, 9–18 h. Menos de 3 ou sem agenda: o que houver. */
  freeSlots(jobPostingId: string): Promise<Date[]>;
  /** BOOKED = evento criado com o link do Meet; TAKEN = o horário já não está livre (outro prestador, ou a agenda ocupou). */
  book(input: { jobPostingId: string; workerId: string; startsAt: Date }): Promise<'BOOKED' | 'TAKEN'>;
}
