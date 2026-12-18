// Escolha de horário do encuadre (spec 123 DF-15, SUP-23, SUP-24): o prestador escolheu 1/2/3 entre os horários que o S2/S2_RE/S4B
// ofereceu. Reserva o horário GRAVADO no passo (nunca reconsulta a agenda para saber qual foi) e entrega o resultado à máquina.
import { r04Offer } from './reguaMachines';
import type { HandleReguaEventUseCase } from './HandleReguaEventUseCase';
import type { ReguaInstanceRow, ReguaRepository, ReportError } from './ports';
import type { EncuadreSlots, SlotChoice } from './replyPorts';

export type ChooseEncuadreSlotDeps = {
  repo: Pick<ReguaRepository, 'listSteps' | 'signalKinds'>;
  slots: EncuadreSlots;
  events: Pick<HandleReguaEventUseCase, 'execute'>;
  /** Falha da reserva no link do e-mail: só o nome da classe do erro e o id da instância (a mensagem pode ecoar o e-mail do AT). */
  reportError?: ReportError;
};

type Outcome = 'DONE' | 'NOTHING' | 'FAILED';

export class ChooseEncuadreSlotUseCase implements SlotChoice {
  constructor(private readonly deps: ChooseEncuadreSlotDeps) {}

  async pick(instance: ReguaInstanceRow, choice: 1 | 2 | 3): Promise<boolean> {
    return (await this.choose(instance, choice, false)) !== 'NOTHING';
  }

  /** Link "agendar" do e-mail: o prestador nunca vê erro; a reserva que quebra segue o caminho do horário tomado. */
  async pickOrReoffer(instance: ReguaInstanceRow, choice: 1 | 2 | 3): Promise<Outcome> {
    return this.choose(instance, choice, true);
  }

  private async choose(instance: ReguaInstanceRow, choice: 1 | 2 | 3, reofferOnError: boolean): Promise<Outcome> {
    const { jobPostingId, workerId } = instance;
    if (instance.regua !== 'R04_ENCUADRE' || !jobPostingId) return 'NOTHING';
    const { phase, slots } = await r04Offer(this.deps.repo, instance);
    // Só há o que escolher diante de uma oferta aberta; a 2ª entrega da mesma resposta cai aqui e não reserva de novo.
    if (phase !== 'OFFERED' && phase !== 'NO_SHOW') return 'NOTHING';
    const startsAt = slots?.[choice - 1];
    if (!startsAt) return 'NOTHING';

    const key = { workerId, jobPostingId };
    let booked: 'BOOKED' | 'TAKEN' | 'FAILED';
    try {
      booked = await this.deps.slots.book({ jobPostingId, workerId, startsAt });
    } catch (err) {
      if (!reofferOnError) throw err;
      const failure = new Error((err as object | null)?.constructor?.name ?? 'unknown');
      failure.name = 'ReguaSlotBookFailed';
      this.deps.reportError?.(failure, { source: 'ChooseEncuadreSlotUseCase:book', instanceId: instance.id });
      booked = 'FAILED'; // a transação da reserva voltou inteira: nada reservado, a participação faltada segue aberta
    }
    if (booked !== 'BOOKED') {
      // DF-15: horário tomado → 3 novos (uma vez só, SUP-23: a máquina decide se ainda reoferece ou só avisa o recrutador).
      const fresh = await this.deps.slots.freeSlots(jobPostingId);
      await this.deps.events.execute({ regua: 'R04_ENCUADRE', ...key, event: { type: 'SLOT_TAKEN', slots: fresh } });
      return booked === 'FAILED' ? 'FAILED' : 'DONE';
    }
    await this.deps.events.execute({ regua: 'R04_ENCUADRE', ...key, event: { type: 'SLOT_PICKED', choice } });
    return 'DONE';
  }
}
