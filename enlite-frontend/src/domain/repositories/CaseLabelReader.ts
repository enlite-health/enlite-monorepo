import type { CaseLabel } from '../entities/Chat';

export interface CaseLabelReader {
  /** At most 100 references per call. An unknown reference is absent from the answer. */
  read(refs: string[]): Promise<CaseLabel[]>;
}
