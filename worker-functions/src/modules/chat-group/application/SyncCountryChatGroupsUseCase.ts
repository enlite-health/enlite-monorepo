/** The daily pass over the patients of a country that have a group, a discharge to enforce or a failed sync (spec 134, phase 12, §4.3): the retry of anything that failed. */
import type { SyncCandidatesPort } from './ports/ChatGroupPorts';
import { refusedOrders, type SyncPatientChatGroupUseCase } from './SyncPatientChatGroupUseCase';

export class SyncCountryChatGroupsUseCase {
  constructor(
    private readonly candidates: SyncCandidatesPort,
    private readonly sync: Pick<SyncPatientChatGroupUseCase, 'execute'>,
    private readonly report: (error: Error) => void,
  ) {}

  async execute(country: string): Promise<{ checked: number; failures: number }> {
    const out = { checked: 0, failures: 0 };
    const failed = (err: unknown): void => {
      out.failures++;
      this.report(err instanceof Error ? err : new Error(String(err)));
    };
    const patientIds = await this.candidates.listSyncCandidates(country).catch((err) => (failed(err), []));
    for (const patientId of patientIds) {
      out.checked++;
      await this.sync.execute(patientId).then((counts) => counts.failed > 0 && failed(refusedOrders(counts)), failed);
    }
    return out;
  }
}
