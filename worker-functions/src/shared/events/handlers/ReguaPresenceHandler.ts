import type { HandleReguaEventUseCase } from '@modules/regua/application/HandleReguaEventUseCase';
import type { Attendance } from '@modules/regua/domain/regua04Encuadre';

export type ReguaPresenceHandlerDeps = {
  handle: Pick<HandleReguaEventUseCase, 'execute'>;
  /** 3 horários livres do recrutador da vaga (T057 troca o provedor). Sem agenda ou sem 3 horários o S4b pula e abre o sinal (SUP-20). */
  freeSlots: (jobPostingId: string) => Promise<Date[]>;
  /** Encerra a participação faltada do AT na vaga (mesmo carimbo do "encerrar evento" do recrutador), mantendo a ausência gravada. */
  closeNoShow: (workerId: string, jobPostingId: string) => Promise<void>;
};

/** O que o job de presença entrega à régua: a presença medida do convocado, só ids (nada de nome nem PII). */
export type PresenceReguaEvent = { attendance: Attendance; workerId: string; jobPostingId: string };

/**
 * Presença do enquadre → R04 (spec 123 T051): `present` encerra a régua; `absent` abre o S4b com os horários livres da vaga.
 * SUP-21: `unidentified` e vazio seguem como estão (a máquina não os trata como ausência) e nem pedem horários.
 * Idempotente: a máquina só reage na fase CONFIRMED, então uma 2ª entrega é no-op.
 * `absent` com a R04 reagindo encerra a participação faltada: o índice `uq_enquadre_participant_um_aberto` (1 participação aberta por AT
 * na vaga) recusaria a reserva do horário que o AT escolher no S4b. Sem R04 aberta, a participação fica com o recrutador, como antes.
 */
export function createReguaPresenceHandler(deps: ReguaPresenceHandlerDeps) {
  return async ({ attendance, workerId, jobPostingId }: PresenceReguaEvent): Promise<void> => {
    const slots = attendance === 'absent' ? await deps.freeSlots(jobPostingId) : [];
    const { applied } = await deps.handle.execute({ regua: 'R04_ENCUADRE', event: { type: 'ATTENDANCE', attendance, slots }, workerId, jobPostingId });
    if (attendance === 'absent' && applied) await deps.closeNoShow(workerId, jobPostingId);
  };
}
