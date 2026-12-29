import type { OpenReguaUseCase } from '@modules/regua/application/OpenReguaUseCase';
import type { OpenNextPrescreeningUseCase } from '@modules/regua/application/OpenNextPrescreeningUseCase';
import type { HandleReguaEventUseCase } from '@modules/regua/application/HandleReguaEventUseCase';
import type { Verdict } from '@modules/regua/domain/regua04Encuadre';

export type ReguaPrescreeningHandlerDeps = {
  open: Pick<OpenReguaUseCase, 'execute'>;
  handle: Pick<HandleReguaEventUseCase, 'execute'>;
  next: Pick<OpenNextPrescreeningUseCase, 'execute'>;
  /** 3 horários livres do recrutador da vaga (T057 troca o provedor). Sem agenda ou sem 3 horários a máquina do S2 pula e abre o sinal (SUP-20). */
  freeSlots: (jobPostingId: string) => Promise<Date[]>;
};

/** O que o consumidor do pré-screening entrega à régua: só tipo, veredito e ids (já o worker canônico). */
export type PrescreeningReguaEvent = { type: string; verdict: string | null; workerId: string; jobPostingId: string };

const VERDICTS: readonly Verdict[] = ['QUALIFIED', 'IN_DOUBT', 'NOT_QUALIFIED'];

/**
 * Eventos do serviço de pré-screening → régua (spec 123 T049): `COMPLETED` fecha a R03 (vira OK, cancela os lembretes) e abre
 * a R04 (S0); `ANALYZED` com veredito vira `VERDICT` na R04 (QUALIFIED → S2, IN_DOUBT → sinal S1b, NOT_QUALIFIED → fim);
 * `WITHDRAWN` (a prestadora desistiu do questionário) para a R03 da vaga.
 * Nos dois, a vez passa para o próximo questionário pendente da pessoa (spec 137).
 * Idempotente: R03 já concluída e R04 já aberta são no-op. Qualquer outro tipo/veredito não faz nada. Só ids; nada de PII.
 */
export function createReguaPrescreeningHandler(deps: ReguaPrescreeningHandlerDeps) {
  return async ({ type, verdict, workerId, jobPostingId }: PrescreeningReguaEvent): Promise<void> => {
    if (type === 'COMPLETED') {
      await deps.handle.execute({ regua: 'R03_PRESCREENING', event: { type: 'COMPLETED' }, workerId, jobPostingId });
      await deps.open.execute({ regua: 'R04_ENCUADRE', workerId, jobPostingId });
      await deps.next.execute(workerId, jobPostingId);
      return;
    }
    if (type === 'WITHDRAWN') {
      await deps.handle.execute({ regua: 'R03_PRESCREENING', event: { type: 'STOPPED' }, workerId, jobPostingId });
      await deps.next.execute(workerId, jobPostingId);
      return;
    }
    if (type === 'ANALYZED' && verdict && VERDICTS.includes(verdict as Verdict)) {
      const slots = verdict === 'QUALIFIED' ? await deps.freeSlots(jobPostingId) : []; // só o S2 oferece horários
      await deps.handle.execute({ regua: 'R04_ENCUADRE', event: { type: 'VERDICT', verdict: verdict as Verdict, slots }, workerId, jobPostingId });
    }
  };
}
