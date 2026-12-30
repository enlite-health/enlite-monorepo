/**
 * Composition of the chat group sync: the `patient_chat.sync_requested` handler and the daily step of one country.
 * Without `CHAT_SERVICE_URL` (no chat-service in that environment) both do nothing: the event is consumed, because a failed one
 * is never swept again and the daily run would count every patient; the daily run catches everyone up once the URL exists.
 */
import type { Pool } from 'pg';
import type { IdTokenHeaders } from '@modules/case/infrastructure/HttpPresenceReader';
import { DatabaseConnection } from '@shared/database/DatabaseConnection';
import { logger, reportError } from '@shared/logging';
import { SyncCountryChatGroupsUseCase } from '../application/SyncCountryChatGroupsUseCase';
import { refusedOrders, SyncPatientChatGroupUseCase } from '../application/SyncPatientChatGroupUseCase';
import { chatIdTokenHeaders } from './chatIdToken';
import { HttpChatOrders } from './HttpChatOrders';
import { PgChatGroupReader } from './PgChatGroupReader';

export interface ChatGroupSync {
  handler(payload: Record<string, unknown>): Promise<void>;
  /** Answers the number of failures; never throws. */
  syncCountry(country: string): Promise<number>;
}

export function buildChatGroupSync(
  db: Pool = DatabaseConnection.getInstance().getPool(),
  opts: { env?: NodeJS.ProcessEnv; idToken?: IdTokenHeaders } = {},
): ChatGroupSync {
  const baseUrl = (opts.env ?? process.env).CHAT_SERVICE_URL;
  if (!baseUrl) {
    return {
      handler: async () => logger.warn({ msg: '[chat-group] CHAT_SERVICE_URL absent: sync skipped' }),
      syncCountry: async () => 0,
    };
  }
  const reader = new PgChatGroupReader(db);
  const sync = new SyncPatientChatGroupUseCase(reader, new HttpChatOrders({ baseUrl, idToken: opts.idToken ?? chatIdTokenHeaders(opts.env) }));
  const country = new SyncCountryChatGroupsUseCase(reader, sync, (error) => reportError(error, { source: 'SyncCountryChatGroupsUseCase' }));
  return {
    handler: async ({ patientId }) => {
      if (typeof patientId !== 'string') throw new Error('patient_chat.sync_requested without patientId');
      const counts = await sync.execute(patientId);
      logger.info({ msg: '[chat-group] synced', ...counts });
      if (counts.failed > 0) throw refusedOrders(counts);
    },
    syncCountry: async (code) => {
      const result = await country.execute(code);
      logger.info({ msg: '[chat-group] daily sync', country: code, ...result });
      return result.failures;
    },
  };
}
