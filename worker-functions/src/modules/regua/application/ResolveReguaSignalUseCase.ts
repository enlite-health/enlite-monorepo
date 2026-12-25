import { canResolve } from '../domain/signalResolution';
import type { HandleReguaEventUseCase } from './HandleReguaEventUseCase';
import type { Clock } from './ports';
import type { ReguaSignalRow, ReguaSignalStore, SignalResolution } from './signalPorts';

export type ResolveSignalInput = { vacancyId: string; signalId: string; resolution: SignalResolution };
export type ResolveSignalResult = { status: 'RESOLVED' | 'NOT_FOUND' | 'ALREADY_RESOLVED' | 'INVALID_RESOLUTION' };

type Deps = {
  signals: ReguaSignalStore;
  events: Pick<HandleReguaEventUseCase, 'execute'>;
  /** 3 horários livres do recrutador da vaga (mesmo provedor do S2). */
  freeSlots: (jobPostingId: string) => Promise<Date[]>;
  clock?: Clock;
};

/**
 * Botão do recrutador no card do Kanban (DF-14). "Ligação feita" na R02 agenda o F +24 h; "Aprovar para encuadre" no S1b
 * agenda o S2; "Encerrar" só fecha o sinal. O sinal fecha ANTES do evento: se o S2 nasce pulado (sem agenda), a máquina abre
 * um sinal novo e o fechamento tardio o engoliria. Se o evento falha, o sinal reabre e o erro sobe (a tarefa não se perde).
 */
export class ResolveReguaSignalUseCase {
  constructor(private readonly deps: Deps) {}

  async execute({ vacancyId, signalId, resolution }: ResolveSignalInput): Promise<ResolveSignalResult> {
    const signal = await this.deps.signals.findForVacancy(signalId, vacancyId);
    if (!signal) return { status: 'NOT_FOUND' };
    if (signal.resolvedAt) return { status: 'ALREADY_RESOLVED' };
    if (!canResolve(signal.kind, resolution)) return { status: 'INVALID_RESOLUTION' };
    const at = this.deps.clock?.now() ?? new Date();
    if (!(await this.deps.signals.resolve(signalId, resolution, at))) return { status: 'ALREADY_RESOLVED' };
    try {
      await this.applyEffect(signal, resolution);
    } catch (err) {
      await this.deps.signals.reopen(signalId);
      throw err;
    }
    return { status: 'RESOLVED' };
  }

  private async applyEffect(signal: ReguaSignalRow, resolution: SignalResolution): Promise<void> {
    const { workerId, jobPostingId } = signal;
    if (resolution === 'CALL_DONE' && signal.kind === 'CALL_PROFILE') {
      await this.deps.events.execute({ regua: 'R02_PENDING_PROFILE', event: { type: 'CALL_DONE' }, workerId, jobPostingId: null });
    } else if (resolution === 'APPROVED' && jobPostingId) {
      const slots = await this.deps.freeSlots(jobPostingId);
      await this.deps.events.execute({ regua: 'R04_ENCUADRE', event: { type: 'S1B_APPROVED', slots }, workerId, jobPostingId });
    }
  }
}
