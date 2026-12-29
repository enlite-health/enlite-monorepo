import { applyPlan, startPlan, stillApplies } from './reguaMachines';
import type { ReguaDeps, ReguaKey } from './reguaMachines';

/** Abre a instância de uma régua (no máximo uma aberta por chave, garantido pelo banco) e agenda o plano inicial. */
export class OpenReguaUseCase {
  constructor(private readonly deps: ReguaDeps) {}

  async execute(key: ReguaKey): Promise<{ opened: boolean; instanceId?: string }> {
    if (!(await stillApplies(this.deps, key))) return { opened: false };
    const plan = await startPlan(this.deps, key); // lê tudo ANTES de abrir: falha de leitura não deixa instância sem passos
    const instance = await this.deps.repo.openInstance({ ...key, startedAt: this.deps.clock.now() });
    if (!instance) return { opened: false };
    await applyPlan(this.deps, instance, plan);
    return { opened: true, instanceId: instance.id };
  }
}
