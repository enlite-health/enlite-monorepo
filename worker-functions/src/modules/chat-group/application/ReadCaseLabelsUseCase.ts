/**
 * The panel only holds the opaque reference of each conversation (`externalRef` = `patientRefOf`). This answers the case
 * number behind it, inside the countries of the actor. The `patientId` never leaves.
 */
import { patientRefOf } from '@modules/case/domain/patientRef';
import type { CaseLabelReaderPort } from './ports/ChatGroupPorts';

export class CaseLabelCountryScopeError extends Error {
  constructor() {
    super('actor has no country');
    this.name = 'CaseLabelCountryScopeError';
  }
}

export interface CaseLabel {
  ref: string;
  caseNumber: number | null;
}

export class ReadCaseLabelsUseCase {
  constructor(
    private readonly reader: CaseLabelReaderPort,
    private readonly countriesOf: (uid: string) => Promise<readonly string[]>,
  ) {}

  /** An unknown reference, one of another country and one of a deleted patient are all just absent. */
  async execute({ actorUid, refs }: { actorUid: string; refs: readonly string[] }): Promise<CaseLabel[]> {
    const countries = await this.countriesOf(actorUid);
    if (countries.length === 0) throw new CaseLabelCountryScopeError();
    const asked = new Set(refs.map((ref) => ref.toLowerCase()));
    const labels: CaseLabel[] = [];
    for (const { patientId, caseNumber } of await this.reader.listCaseNumbers(countries)) {
      const ref = patientRefOf(patientId);
      if (asked.has(ref)) labels.push({ ref, caseNumber });
    }
    return labels;
  }
}
