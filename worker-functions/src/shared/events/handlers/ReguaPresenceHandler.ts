import type { HandleReguaEventUseCase } from '@modules/regua/application/HandleReguaEventUseCase';
import type { Attendance } from '@modules/regua/domain/regua04Encuadre';

export type ReguaPresenceHandlerDeps = {
  handle: Pick<HandleReguaEventUseCase, 'execute'>;
  /** 3 horários livres do recrutador da vaga (T057 troca o provedor). Sem agenda ou sem 3 horários o S4b pula e abre o sinal (SUP-20). */
  freeSlots: (jobPostingId: string) => Promise<Date[]>;
};

/** O que o job de presença entrega à régua: a presença medida do convocado, só ids (nada de nome nem PII). */
export type PresenceReguaEvent = { attendance: Attendance; workerId: string; jobPostingId: string };

/**
 * Presença do enquadre → R04 (spec 123 T051): `present` encerra a régua; `absent` abre o S4b com os horários livres da vaga.
 * SUP-21: `unidentified` e vazio seguem como estão (a máquina não os trata como ausência) e nem pedem horários.
 * Idempotente: a máquina só reage na fase CONFIRMED, então uma 2ª entrega é no-op.
 */
export function createReguaPresenceHandler(deps: ReguaPresenceHandlerDeps) {
  return async ({ attendance, workerId, jobPostingId }: PresenceReguaEvent): Promise<void> => {
    const slots = attendance === 'absent' ? await deps.freeSlots(jobPostingId) : [];
    await deps.handle.execute({ regua: 'R04_ENCUADRE', event: { type: 'ATTENDANCE', attendance, slots }, workerId, jobPostingId });
  };
}
