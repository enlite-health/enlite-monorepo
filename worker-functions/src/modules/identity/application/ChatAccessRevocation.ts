import { logger, reportError } from '@shared/logging';
import type { ChatAccessPort, ChatAccessStore } from '../ports/ChatAccess';

/** Spec 148, DF-6. `chat` null: no chat-service in this environment, everything is a no-op. */
export class ChatAccessRevocation {
  constructor(
    private readonly store: ChatAccessStore,
    private readonly chat: ChatAccessPort | null,
  ) {}

  /** Call BEFORE deleting: afterwards the login no longer leads to the person. Null: nothing to revoke. */
  async personToRevoke(uid: string): Promise<string | null> {
    return this.chat ? this.store.personRootOf(uid) : null;
  }

  /** Call once the account `uid` is gone. Never throws: the deletion does not depend on the chat. */
  async afterRemoval(personRoot: string | null, uid: string): Promise<void> {
    if (!this.chat || !personRoot) return;
    try {
      // The suspension is of the person, not of the login.
      if (await this.store.hasOtherLiveLogin(personRoot, uid)) return;
      await this.chat.revoke(personRoot);
    } catch (error) {
      logger.warn({ msg: '[chat-access] revocation deferred', error: (error as Error).message });
      await this.store.recordRevokeRequested(personRoot).catch((failure: Error) => {
        reportError(failure, { source: 'ChatAccessRevocation:recordRevokeRequested' });
      });
    }
  }

  /**
   * Handler of the deferred request; throwing keeps it in the sweep. The payload has no login, and an account deleted from the
   * database only keeps its login live in `iam`: so "active again" means a live login that has an account row.
   */
  async handleRequested({ personRoot }: Record<string, unknown>): Promise<void> {
    if (typeof personRoot !== 'string') throw new Error('chat_access.revoke_requested without personRoot');
    if (!this.chat) return logger.warn({ msg: '[chat-access] CHAT_SERVICE_URL absent: revocation skipped' });
    if (await this.store.hasLiveAccount(personRoot)) return logger.info({ msg: '[chat-access] person active again: not suspended' });
    await this.chat.revoke(personRoot);
  }
}
