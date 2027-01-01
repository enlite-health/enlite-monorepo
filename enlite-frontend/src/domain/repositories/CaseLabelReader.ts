import type { CaseLabel } from '../entities/Chat';

export interface PatientCaseLabel extends CaseLabel {
  /** `null` with `patientNameRedacted: false` = the record has no name. */
  patientName: string | null;
  patientNameRedacted: boolean;
}

export interface CaseLabelReader {
  /** At most 100 references per call. An unknown reference is absent from the answer. */
  read(refs: string[]): Promise<PatientCaseLabel[]>;
}
