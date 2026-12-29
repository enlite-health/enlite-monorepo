/**
 * Brings the chat group of one patient in line with the itinerary, the staff and the patient status (spec 134, phase 12, §4.2).
 * Idempotent. A failed order rejects: the daily routine runs the patient again.
 */
import { patientRefOf } from '@modules/case/domain/patientRef';
import { operationDateOf } from '@shared/locale/operationDate';
import { actionForStatus, desiredParticipants, isInItinerary, planParticipantOrders, wasEverServed } from '../domain/chatGroupRules';
import type { ChatGroupPatient, ChatGroupReaderPort, ChatOrdersPort } from './ports/ChatGroupPorts';

export interface SyncCounts {
  added: number;
  removed: number;
  without_login: number;
}

const NO_CHANGE: SyncCounts = { added: 0, removed: 0, without_login: 0 };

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
    if (action === 'CLOSE') return this.close(patientId);
    return this.sync(patientId, patient);
  }

  private async close(patientId: string): Promise<SyncCounts> {
    if (wasEverServed(await this.reader.readStatusHistory(patientId))) {
      const { conversationId } = await this.chat.createCaseGroup(patientRefOf(patientId));
      await this.chat.close(conversationId);
    }
    return NO_CHANGE;
  }

  private async sync(patientId: string, patient: ChatGroupPatient): Promise<SyncCounts> {
    const { conversationId, alreadyExisted } = await this.chat.createCaseGroup(patientRefOf(patientId));
    if (alreadyExisted) await this.chat.reopen(conversationId);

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
    for (const personId of orders.remove) await this.chat.removeParticipant(conversationId, personId);
    for (const { personId, role } of orders.add) await this.chat.addParticipant(conversationId, personId, role);

    return {
      added: orders.add.length,
      removed: orders.remove.length,
      without_login: [...personByUid.values()].filter((person) => person === null).length,
    };
  }
}
