/** What the 24 h check needs: the record and which login it had when the person was blocked (hash, never the uid). */
export interface RelinkBlock {
  workerId: string;
  loginHash: string;
}

/** Books ONE check of a blocked record. Booking the same block again is a no-op. */
export interface RelinkCheckScheduler {
  schedule(block: RelinkBlock): Promise<void>;
}

export interface RelinkBlockReader {
  /** `auth_uid` of the record, or null when nobody should be entering through it (merged, deleted, disabled or test). */
  currentLogin(workerId: string): Promise<string | null>;
}
