/** Composition of DF-6 (spec 148). Without `CHAT_SERVICE_URL` there is no chat to revoke from. */
import type { Pool } from 'pg';
import { googleIdTokenHeaders, type IdTokenHeaders } from '@modules/case/infrastructure/HttpPresenceReader';
import { HttpChatOrders } from '@modules/chat-group/infrastructure/HttpChatOrders';
import { ChatAccessRevocation } from '../application/ChatAccessRevocation';
import type { ChatAccessPort } from '../ports/ChatAccess';
import { PgChatAccessStore } from './PgChatAccessStore';

export function buildChatAccessRevocation(
  db?: Pool,
  opts: { env?: NodeJS.ProcessEnv; idToken?: IdTokenHeaders } = {},
): ChatAccessRevocation {
  const baseUrl = (opts.env ?? process.env).CHAT_SERVICE_URL;
  let chat: ChatAccessPort | null = null;
  if (baseUrl) {
    const client = new HttpChatOrders({ baseUrl, idToken: opts.idToken ?? googleIdTokenHeaders() });
    chat = { revoke: (personRoot) => client.revokePerson(personRoot) };
  }
  return new ChatAccessRevocation(new PgChatAccessStore(db), chat);
}
