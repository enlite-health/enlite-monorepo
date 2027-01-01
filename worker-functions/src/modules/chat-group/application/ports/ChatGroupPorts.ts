/** What the chat group use cases need from outside. The sync reads only ids, statuses and dates; names serve the panel only. */
import type { ItineraryAllocation, Participant, ParticipantRole } from '../../domain/chatGroupRules';

/** `account` = engine account; `null` = never entered. `personId` is `'luz'` for the bot, which is not a person. */
export type ListedParticipant = Participant & { account: string | null };

/** Orders to chat-service. A failure other than the ones below must reject. */
export interface ChatOrdersPort {
  /** `alreadyExisted` = chat-service answered 409 with the id of the group. */
  createCaseGroup(externalRef: string): Promise<{ conversationId: string; alreadyExisted: boolean }>;
  /** No effect on a group that is open. */
  reopen(conversationId: string): Promise<void>;
  /** No effect on a group that is closed. */
  close(conversationId: string): Promise<void>;
  /** Active participants only. */
  listParticipants(conversationId: string): Promise<ListedParticipant[]>;
  addParticipant(conversationId: string, personId: string, role: ParticipantRole): Promise<void>;
  /** A person who never took part is not an error. */
  removeParticipant(conversationId: string, personId: string): Promise<void>;
}

export interface ConversationLinkPort {
  /** What the conversation is linked to (`externalRef` null = nothing). `null` = no such conversation. */
  readLink(conversationId: string): Promise<{ externalRef: string | null } | null>;
  /** External refs of the conversations the person takes part in now, closed ones included. Unlinked ones are left out. */
  listRefsOfPerson(personId: string): Promise<string[]>;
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
  /** Patients of the country whose status keeps a group (`SYNC`), the discharged ones with an allocation whose discharge or last allocation end is recent, plus those with a sync event that failed in the last 7 days. */
  listSyncCandidates(country: string): Promise<string[]>;
}

export interface PatientCaseNumber {
  patientId: string;
  /** The effective one: of the patient, else the highest among the job postings. */
  caseNumber: number | null;
  firstName: string | null;
  lastName: string | null;
}

export interface CaseLabelReaderPort {
  /** Every patient of these countries that is not deleted. */
  listCaseNumbers(countries: readonly string[]): Promise<PatientCaseNumber[]>;
}

export interface StaffName {
  personId: string;
  displayName: string | null;
}

/** A worker record behind a person. A person may have more than one login, so more than one record. */
export interface ProviderRecord {
  personId: string;
  workerId: string;
  /** Login uid of the record. */
  uid: string;
  firstNameEncrypted: string | null;
  lastNameEncrypted: string | null;
}

/** An itinerary allocation with its weekly slot. Status and dates are judged by the domain. */
export interface ShiftAllocation extends ItineraryAllocation {
  /** Country of the patient: it decides what "today" is. */
  country: string;
  /** 0 = Sunday. */
  weekday: number;
  /** `HH:mm`. */
  start: string;
  end: string;
}

export interface RosterReaderPort {
  /** Root person of the login, `null` when the person has no login identity. */
  findPersonId(uid: string): Promise<string | null>;
  readStaffNames(personIds: readonly string[]): Promise<StaffName[]>;
  readProviders(personIds: readonly string[]): Promise<ProviderRecord[]>;
  /** Allocations of the current slots of the patient's ACTIVE contracted services. */
  readShiftAllocations(patientId: string): Promise<ShiftAllocation[]>;
}
