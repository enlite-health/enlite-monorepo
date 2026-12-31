/**
 * Who is who in one chat conversation of the panel (spec 134, phase 14.1, §D.5). chat-service holds no name: it gives the
 * person, the role and the engine account; the names come from here, each under the cell of the screen that shows it.
 * `ref` comes from the body: it must be what the conversation is linked to, checked before anything else is read.
 */
import { canReadPatientContainer, canReadPatientOperational } from '@modules/case/application/patientContainerAccess';
import { projectWorkerDisplayNames } from '@modules/case/application/workerDisplayNames';
import { patientRefOf } from '@modules/case/domain/patientRef';
import type { Decryptor } from '@modules/identity/permissions';
import { canReadWorkerContainer } from '@modules/worker/application/workerContainerAccess';
import { operationDateOf } from '@shared/locale/operationDate';
import { isInItinerary, type ParticipantRole } from '../domain/chatGroupRules';
import type { CaseLabelReaderPort, ChatOrdersPort, ConversationLinkPort, ProviderRecord, RosterReaderPort, ShiftAllocation } from './ports/ChatGroupPorts';

/** Not a person: it never reaches `iam.person_root`. */
const BOT_REF = 'luz';

export class RosterNotParticipantError extends Error {
  constructor() {
    super('actor is not a participant');
    this.name = 'RosterNotParticipantError';
  }
}

export class RosterConversationNotFoundError extends Error {
  constructor() {
    super('conversation not found');
    this.name = 'RosterConversationNotFoundError';
  }
}

export class RosterRefMismatchError extends Error {
  constructor() {
    super('conversation is not linked to the reference asked');
    this.name = 'RosterRefMismatchError';
  }
}

export interface RosterShift {
  /** 0 = Sunday. */
  weekdays: number[];
  start: string;
  end: string;
}

export interface RosterParticipant {
  account: string | null;
  role: ParticipantRole | 'agent' | 'bot';
  /** `null` with `redacted: false` = the record has no name. */
  name: string | null;
  redacted: boolean;
  shifts: RosterShift[];
}

export interface ConversationRoster {
  patientId: string | null;
  participants: RosterParticipant[];
}

export interface ReadConversationRosterInput {
  actorUid: string;
  /** Those of the request; `null` = the engine did not decide. */
  cells: string[] | null;
  conversationId: string;
  ref: string;
  /** Contact trail: the providers whose name left in the answer. */
  onContactNamed: (workerIds: string[]) => void;
}

export class ReadConversationRosterUseCase {
  constructor(
    private readonly reader: RosterReaderPort,
    private readonly patients: CaseLabelReaderPort,
    private readonly chat: Pick<ChatOrdersPort, 'listParticipants'> & ConversationLinkPort,
    private readonly countriesOf: (uid: string) => Promise<readonly string[]>,
    private readonly kms: Decryptor,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async execute({ actorUid, cells, conversationId, ref, onContactNamed }: ReadConversationRosterInput): Promise<ConversationRoster> {
    const link = await this.chat.readLink(conversationId);
    if (!link) throw new RosterConversationNotFoundError();
    if (link.externalRef?.toLowerCase() !== ref.toLowerCase()) throw new RosterRefMismatchError();

    const actor = await this.reader.findPersonId(actorUid);
    const listed = await this.chat.listParticipants(conversationId);
    if (!listed.some((p) => p.personId === actor)) throw new RosterNotParticipantError();

    const patientId = await this.findPatientId(actorUid, ref);
    const idsOf = (role: ParticipantRole): string[] => listed.filter((p) => p.role === role && p.personId !== BOT_REF).map((p) => p.personId);
    const staff = new Map((await this.reader.readStaffNames(idsOf('staff'))).map((s) => [s.personId, s.displayName]));
    const providers = await this.reader.readProviders(idsOf('member'));
    const workerNames = await projectWorkerDisplayNames(new Map(providers.map((p) => [p.workerId, p])), cells, this.kms);
    const contactRedacted = !canReadWorkerContainer(cells, 'contact');
    const allocations = patientId && canReadPatientContainer(cells, 'services') ? await this.currentAllocations(patientId) : [];

    const named: string[] = [];
    const describe = (personId: string, role: string): Pick<RosterParticipant, 'name' | 'redacted' | 'shifts'> => {
      if (role === 'staff') return { name: staff.get(personId) ?? null, redacted: false, shifts: [] };
      if (role !== 'member') return { name: null, redacted: false, shifts: [] };
      const records: ProviderRecord[] = providers.filter((p) => p.personId === personId);
      const record = records.find((p) => workerNames.get(p.workerId));
      if (record) named.push(record.workerId);
      const uids = new Set(records.map((p) => p.uid));
      return {
        name: record ? (workerNames.get(record.workerId) ?? null) : null,
        redacted: contactRedacted,
        shifts: groupShifts(allocations.filter((a) => uids.has(a.uid))),
      };
    };

    const participants = listed.map(({ personId, role, account }): RosterParticipant => {
      if (personId === BOT_REF) return { account, role: 'bot', name: 'Luz', redacted: false, shifts: [] };
      return { account, role, ...describe(personId, role) };
    });
    onContactNamed(named);
    return { patientId: canReadPatientOperational(cells) ? patientId : null, participants };
  }

  /** `null` = no patient of the actor's countries behind the reference. */
  private async findPatientId(actorUid: string, ref: string): Promise<string | null> {
    const countries = await this.countriesOf(actorUid);
    if (countries.length === 0) return null;
    const asked = ref.toLowerCase();
    const found = (await this.patients.listCaseNumbers(countries)).find((p) => patientRefOf(p.patientId) === asked);
    return found?.patientId ?? null;
  }

  private async currentAllocations(patientId: string): Promise<ShiftAllocation[]> {
    const now = this.now();
    return (await this.reader.readShiftAllocations(patientId)).filter((a) => isInItinerary(a, operationDateOf(a.country, now)));
  }
}

/** One line per time range, with the weekdays it repeats on. */
function groupShifts(allocations: readonly ShiftAllocation[]): RosterShift[] {
  const byRange = new Map<string, RosterShift>();
  for (const { weekday, start, end } of [...allocations].sort((a, b) => a.start.localeCompare(b.start) || a.end.localeCompare(b.end))) {
    const shift = byRange.get(`${start}-${end}`) ?? { weekdays: [], start, end };
    if (!shift.weekdays.includes(weekday)) shift.weekdays = [...shift.weekdays, weekday].sort((a, b) => a - b);
    byRange.set(`${start}-${end}`, shift);
  }
  return [...byRange.values()];
}
