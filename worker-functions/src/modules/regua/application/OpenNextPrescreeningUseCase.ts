import { OpenReguaUseCase } from './OpenReguaUseCase';
import type { ReguaDeps } from './reguaMachines';

/**
 * Spec 137: the questionnaire that had the turn is over (completed, withdrawn, decided, vacancy closed), so the reminders of the next
 * pending one start. Never called when the sequence ends without an answer: who ignored one is not chased about the others.
 * Idempotent: with another one still owed and open, nothing opens.
 */
export class OpenNextPrescreeningUseCase {
  private readonly open: OpenReguaUseCase;

  constructor(private readonly deps: ReguaDeps) {
    this.open = new OpenReguaUseCase(deps);
  }

  /** `finishedJobPostingId`: the event may still be inside its transaction, so the list can show that vacancy as pending. */
  async execute(workerId: string, finishedJobPostingId: string | null = null): Promise<void> {
    // Registration pending: its completion opens the questionnaire (R02 → R03).
    if ((await this.deps.repo.findOpenInstances({ workerId, regua: 'R02_PENDING_PROFILE' })).length > 0) return;
    const jobPostingId = await this.deps.facts.nextPrescreening(workerId, finishedJobPostingId);
    if (jobPostingId) await this.open.execute({ regua: 'R03_PRESCREENING', workerId, jobPostingId });
  }
}
