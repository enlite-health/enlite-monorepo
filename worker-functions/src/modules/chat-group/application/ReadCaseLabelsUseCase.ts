/**
 * The panel only holds the opaque reference of each conversation (`externalRef` = `patientRefOf`). This answers the case
 * number behind it, inside the countries of the actor, and the patient name under `patient_identity:read`. The `patientId`
 * never leaves.
 */
import { canReadPatientContainer } from '@modules/case/application/patientContainerAccess';
import { patientRefOf } from '@modules/case/domain/patientRef';
import type { CaseLabelReaderPort } from './ports/ChatGroupPorts';
import { refusalError } from './refusalError';

export class CaseLabelCountryScopeError extends refusalError('CaseLabelCountryScopeError', 'actor has no country') {}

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
  ) {}

  /**
   * An unknown reference, one of another country and one of a deleted patient are all just absent.
   * `cells`: those of the request; `null` = the engine did not decide. A caller that declares none gets no name.
   */
  async execute({ actorUid, refs, cells = [] }: { actorUid: string; refs: readonly string[]; cells?: readonly string[] | null }): Promise<CaseLabel[]> {
    const redacted = !canReadPatientContainer(cells, 'identity');
    const countries = await this.countriesOf(actorUid);
    if (countries.length === 0) throw new CaseLabelCountryScopeError();
    const asked = new Set(refs.map((ref) => ref.toLowerCase()));
    const labels: CaseLabel[] = [];
    for (const { patientId, caseNumber, firstName, lastName } of await this.reader.listCaseNumbers(countries)) {
      const ref = patientRefOf(patientId);
      if (!asked.has(ref)) continue;
      const patientName = redacted ? null : [firstName, lastName].filter(Boolean).join(' ') || null;
      labels.push({ ref, caseNumber, patientName, patientNameRedacted: redacted });
    }
    return labels;
  }
}
