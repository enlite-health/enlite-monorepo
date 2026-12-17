// Escolha de horário do encuadre (spec 123 DF-15, SUP-23, SUP-24): o prestador escolheu 1/2/3 entre os horários que o S2/S2_RE/S4B
// ofereceu. Reserva o horário GRAVADO no passo (nunca reconsulta a agenda para saber qual foi) e entrega o resultado à máquina.
import { r04Offer } from './reguaMachines';
import type { HandleReguaEventUseCase } from './HandleReguaEventUseCase';
import type { ReguaInstanceRow, ReguaRepository } from './ports';
import type { EncuadreSlots, SlotChoice } from './replyPorts';

export type ChooseEncuadreSlotDeps = {
  repo: Pick<ReguaRepository, 'listSteps' | 'signalKinds'>;
  slots: EncuadreSlots;
  events: Pick<HandleReguaEventUseCase, 'execute'>;
};

export class ChooseEncuadreSlotUseCase implements SlotChoice {
  constructor(private readonly deps: ChooseEncuadreSlotDeps) {}

  async pick(instance: ReguaInstanceRow, choice: 1 | 2 | 3): Promise<boolean> {
    const { jobPostingId, workerId } = instance;
    if (instance.regua !== 'R04_ENCUADRE' || !jobPostingId) return false;
    const { phase, slots } = await r04Offer(this.deps.repo, instance);
    // Só há o que escolher diante de uma oferta aberta; a 2ª entrega da mesma resposta cai aqui e não reserva de novo.
    if (phase !== 'OFFERED' && phase !== 'NO_SHOW') return false;
    const startsAt = slots?.[choice - 1];
    if (!startsAt) return false;

    const key = { workerId, jobPostingId };
    if ((await this.deps.slots.book({ jobPostingId, workerId, startsAt })) === 'TAKEN') {
      // DF-15: horário tomado → 3 novos (uma vez só, SUP-23: a máquina decide se ainda reoferece ou só avisa o recrutador).
      const fresh = await this.deps.slots.freeSlots(jobPostingId);
      await this.deps.events.execute({ regua: 'R04_ENCUADRE', ...key, event: { type: 'SLOT_TAKEN', slots: fresh } });
      return true;
    }
    await this.deps.events.execute({ regua: 'R04_ENCUADRE', ...key, event: { type: 'SLOT_PICKED', choice } });
    return true;
  }
}
