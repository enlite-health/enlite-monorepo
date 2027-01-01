/** Spec 148, DF-6: a deleted account drops out of the chat. The person is `iam.person_root`; no login, name or e-mail goes out. */
export interface ChatAccessPort {
  /** Suspends the person in the chat. Idempotent. */
  revoke(personRoot: string): Promise<void>;
}

export interface ChatAccessStore {
  /** Person behind a live login; null when there is none. */
  personRootOf(uid: string): Promise<string | null>;
  /** A live login of the person other than `uid`. */
  hasOtherLiveLogin(personRoot: string, uid: string): Promise<boolean>;
  /** A live login that still has its account row: what a late revocation must not suspend. */
  hasLiveAccount(personRoot: string): Promise<boolean>;
  /** Leaves `chat_access.revoke_requested` for the chat sweep, with the person and nothing else. */
  recordRevokeRequested(personRoot: string): Promise<void>;
}
