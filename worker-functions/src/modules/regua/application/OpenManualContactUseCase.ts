import type { Clock, ReguaRepository } from './ports';

/**
 * AT compatível FORA do raio do convite (DF-5): nenhuma mensagem. Fica só o sinal `MANUAL_OUT_OF_RADIUS` para o recrutador (DF-14).
 * A instância nasce já encerrada: sem passos, uma R01 aberta receberia o C-E quando a vaga fechasse, para quem nunca recebeu o C0.
 */
export class OpenManualContactUseCase {
  constructor(private readonly deps: { repo: Pick<ReguaRepository, 'openInstance' | 'openSignal' | 'endInstance'>; clock: Clock }) {}

  async execute(key: { workerId: string; jobPostingId: string }): Promise<{ opened: boolean }> {
    const startedAt = this.deps.clock.now();
    const instance = await this.deps.repo.openInstance({ regua: 'R01_INVITE', ...key, startedAt });
    if (!instance) return { opened: false };
    await this.deps.repo.openSignal(instance.id, 'MANUAL_OUT_OF_RADIUS', startedAt);
    await this.deps.repo.endInstance(instance.id, 'STOPPED_BY_EVENT', new Date(startedAt.getTime() + 1)); // CHECK: ended_at > started_at
    return { opened: true };
  }
}
