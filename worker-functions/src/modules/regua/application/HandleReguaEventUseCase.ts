import { applyPlan, eventPlan } from './reguaMachines';
import type { ReguaDeps, ReguaEvent } from './reguaMachines';

export type { ReguaEvent } from './reguaMachines';
export type HandleReguaEventInput = ReguaEvent & { workerId: string; jobPostingId: string | null };

/** Entrega um evento à máquina da instância aberta e aplica o plano que ela devolve. */
export class HandleReguaEventUseCase {
  constructor(private readonly deps: ReguaDeps) {}

  async execute(input: HandleReguaEventInput): Promise<{ applied: boolean }> {
    const { workerId, jobPostingId } = input;
    // O motivo chega depois da R: a instância já pode ter fechado, e a gravação é do caso de uso (não da máquina).
    if (input.regua === 'R01_INVITE' && input.event.type === 'REASON') {
      if (!jobPostingId) return { applied: false };
      return { applied: await this.deps.repo.recordDeclineReason(workerId, jobPostingId, input.event.reason) };
    }
    const [instance] = await this.deps.repo.findOpenInstances({ workerId, regua: input.regua, jobPostingId });
    if (!instance) return { applied: false };
    const plan = await eventPlan(this.deps, instance, input);
    if (!plan) return { applied: false };
    await applyPlan(this.deps, instance, plan);
    return { applied: true };
  }
}
