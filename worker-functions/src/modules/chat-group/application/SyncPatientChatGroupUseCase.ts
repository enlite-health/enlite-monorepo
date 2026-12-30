/**
 * Brings the chat group of one patient in line with the itinerary, the staff and the patient status (spec 134, phase 12, §4.2).
 * Idempotent. A refused participant order does not stop the others: it is counted in `failed`, and the caller reports the run as failed.
 */
import { patientRefOf } from '@modules/case/domain/patientRef';
import { operationDateOf } from '@shared/locale/operationDate';
import { actionForStatus, desiredParticipants, isInItinerary, planParticipantOrders, wasEverServed } from '../domain/chatGroupRules';
import type { ChatGroupPatient, ChatGroupReaderPort, ChatOrdersPort } from './ports/ChatGroupPorts';

export interface SyncCounts {
  added: number;
  removed: number;
  without_login: number;
  /** Participant orders chat-service refused. Above zero, the run failed for this patient. */
  failed: number;
  /** Message of the first refusal (route label and code, no id). */
  refusal?: string;
}

export function refusedOrders({ failed, refusal }: SyncCounts): Error {
  return new Error(`chat group sync: ${failed} participant order(s) refused (${refusal})`);
}

const NO_CHANGE: SyncCounts = { added: 0, removed: 0, without_login: 0, failed: 0 };

export class SyncPatientChatGroupUseCase {
  constructor(
    private readonly reader: ChatGroupReaderPort,
    private readonly chat: ChatOrdersPort,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async execute(patientId: string): Promise<SyncCounts> {
    const patient = await this.reader.findPatient(patientId);
    const action = actionForStatus(patient?.status ?? null);
    if (patient === null || action === 'NONE') return NO_CHANGE;
    // A patient who went from the funnel to discharge never had a group: none is created.
    if (action === 'CLOSE' && !wasEverServed(await this.reader.readStatusHistory(patientId))) return NO_CHANGE;

    const { conversationId, alreadyExisted } = await this.chat.createCaseGroup(patientRefOf(patientId));
    // chat-service accepts participant orders on a closed group, so a discharged one is never reopened.
    if (alreadyExisted && action === 'SYNC') await this.chat.reopen(conversationId);
    const counts = await this.applyParticipants(patientId, patient, conversationId);
    // Closed even with a refused removal: the run still counts as failed and is retried.
    if (action === 'CLOSE') await this.chat.close(conversationId);
    return counts;
  }

  private async applyParticipants(patientId: string, patient: ChatGroupPatient, conversationId: string): Promise<SyncCounts> {
    const today = operationDateOf(patient.country, this.now());
    const providerUids = (await this.reader.readAllocations(patientId)).filter((a) => isInItinerary(a, today)).map((a) => a.uid);
    const staffUids = await this.reader.readStaffUids(patient.country);

    const personByUid = new Map<string, string | null>();
    for (const uid of new Set([...providerUids, ...staffUids])) personByUid.set(uid, await this.reader.findPersonId(uid));
    const peopleOf = (uids: string[]): string[] => uids.flatMap((uid) => personByUid.get(uid) ?? []);

    const orders = planParticipantOrders(
      desiredParticipants(peopleOf(providerUids), peopleOf(staffUids)),
      await this.chat.listParticipants(conversationId),
    );
    const refusals: string[] = [];
    const attempt = (order: Promise<void>): Promise<number> =>
      order.then(
        () => 1,
        (err: unknown) => {
          refusals.push(err instanceof Error ? err.message : String(err));
          return 0;
        },
      );
    let removed = 0;
    let added = 0;
    for (const personId of orders.remove) removed += await attempt(this.chat.removeParticipant(conversationId, personId));
    for (const { personId, role } of orders.add) added += await attempt(this.chat.addParticipant(conversationId, personId, role));

    return {
      added,
      removed,
      without_login: [...personByUid.values()].filter((person) => person === null).length,
      failed: refusals.length,
      ...(refusals.length > 0 ? { refusal: refusals[0] } : {}),
    };
  }
}
