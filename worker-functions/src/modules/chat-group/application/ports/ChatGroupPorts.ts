/** Everything `SyncPatientChatGroupUseCase` needs from outside. Only ids, statuses and dates: no name, e-mail or clinical data. */
import type { ItineraryAllocation, Participant, ParticipantRole } from '../../domain/chatGroupRules';

/** Orders to chat-service. A failure other than the ones below must reject. */
export interface ChatOrdersPort {
  /** `alreadyExisted` = chat-service answered 409 with the id of the group. */
  createCaseGroup(externalRef: string): Promise<{ conversationId: string; alreadyExisted: boolean }>;
  /** No effect on a group that is open. */
  reopen(conversationId: string): Promise<void>;
  /** No effect on a group that is closed. */
  close(conversationId: string): Promise<void>;
  /** Active participants only. */
  listParticipants(conversationId: string): Promise<Participant[]>;
  addParticipant(conversationId: string, personId: string, role: ParticipantRole): Promise<void>;
  /** A person who never took part is not an error. */
  removeParticipant(conversationId: string, personId: string): Promise<void>;
}

export interface ChatGroupPatient {
  status: string | null;
  country: string;
}

export interface ChatGroupReaderPort {
  /** `null` = no such patient, or deleted. */
  findPatient(patientId: string): Promise<ChatGroupPatient | null>;
  /** Every status the patient has been in, from the status history. */
  readStatusHistory(patientId: string): Promise<string[]>;
  /** Itinerary allocations of the patient's ACTIVE contracted services, the same scope the itinerary readers use. */
  readAllocations(patientId: string): Promise<ItineraryAllocation[]>;
  /** Login uids of the staff who hold `patient_chat:join` for the country. */
  readStaffUids(country: string): Promise<string[]>;
  /** Root person of the login, `null` when the person has no login identity. */
  findPersonId(uid: string): Promise<string | null>;
}

export interface SyncCandidatesPort {
  /** Patients of the country whose status keeps a group (`SYNC`), plus those with a sync event that failed in the last 7 days. */
  listSyncCandidates(country: string): Promise<string[]>;
}

export interface PatientCaseNumber {
  patientId: string;
  /** The effective one: of the patient, else the highest among the job postings. */
  caseNumber: number | null;
}

export interface CaseLabelReaderPort {
  /** Every patient of these countries that is not deleted. */
  listCaseNumbers(countries: readonly string[]): Promise<PatientCaseNumber[]>;
}
