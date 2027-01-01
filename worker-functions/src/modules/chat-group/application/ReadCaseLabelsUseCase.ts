/**
 * The panel only holds the opaque reference of each conversation (`externalRef` = `patientRefOf`). This answers the case
 * number behind it, only for the conversations the actor takes part in, inside the countries of the actor, and the patient
 * name under `patient_identity:read`. The `patientId` never leaves.
 * A closed conversation keeps its number: chat-service still lists it to its participants, who still read its history.
 */
import { canReadPatientContainer } from '@modules/case/application/patientContainerAccess';
import { patientRefOf } from '@modules/case/domain/patientRef';
import type { CaseLabelReaderPort, ConversationLinkPort, RosterReaderPort } from './ports/ChatGroupPorts';
import { refusalError } from './refusalError';

export class CaseLabelCountryScopeError extends refusalError('CaseLabelCountryScopeError', 'actor has no country') {}
/** The participation could not be checked, so nothing is answered. `cause` = what the adapter said. */
export class CaseLabelChatUnavailableError extends refusalError('CaseLabelChatUnavailableError', 'chat-service unavailable') {}

export interface CaseLabel {
  ref: string;
  caseNumber: number | null;
  /** `null` with `patientNameRedacted: false` = the record has no name. */
  patientName: string | null;
  patientNameRedacted: boolean;
}

export class ReadCaseLabelsUseCase {
  constructor(
    private readonly reader: CaseLabelReaderPort,
    private readonly countriesOf: (uid: string) => Promise<readonly string[]>,
    private readonly persons: Pick<RosterReaderPort, 'findPersonId'>,
    private readonly chat: Pick<ConversationLinkPort, 'listRefsOfPerson'>,
  ) {}

  /**
   * An unknown reference, one of a conversation the actor is not in, one of another country and one of a deleted patient
   * are all just absent. Participation is crossed before any patient is read.
   * `cells`: those of the request; `null` = the engine did not decide. A caller that declares none gets no name.
   */
  async execute({ actorUid, refs, cells = [] }: { actorUid: string; refs: readonly string[]; cells?: readonly string[] | null }): Promise<CaseLabel[]> {
    const redacted = !canReadPatientContainer(cells, 'identity');
    const mine = await this.refsOfActor(actorUid);
    const countries = await this.countriesOf(actorUid);
    if (countries.length === 0) throw new CaseLabelCountryScopeError();
    const asked = new Set(refs.map((ref) => ref.toLowerCase()).filter((ref) => mine.has(ref)));
    if (asked.size === 0) return [];
    const labels: CaseLabel[] = [];
    for (const { patientId, caseNumber, firstName, lastName } of await this.reader.listCaseNumbers(countries)) {
      const ref = patientRefOf(patientId);
      if (!asked.has(ref)) continue;
      const patientName = redacted ? null : [firstName, lastName].filter(Boolean).join(' ') || null;
      labels.push({ ref, caseNumber, patientName, patientNameRedacted: redacted });
    }
    return labels;
  }

  private async refsOfActor(actorUid: string): Promise<Set<string>> {
    const personId = await this.persons.findPersonId(actorUid);
    if (!personId) return new Set();
    const refs = await this.chat.listRefsOfPerson(personId).catch((cause: unknown) => {
      throw Object.assign(new CaseLabelChatUnavailableError(), { cause });
    });
    return new Set(refs.map((ref) => ref.toLowerCase()));
  }
}
