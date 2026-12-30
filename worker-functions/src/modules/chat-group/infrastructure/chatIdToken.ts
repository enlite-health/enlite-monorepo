/**
 * ID token for chat-service's service routes (spec 134 D3). With `CHAT_CALLER_SERVICE_ACCOUNT` the token is minted as
 * that account, the only one chat-service accepts orders from in production; without it, as the runtime account.
 */
import { GoogleAuth, IdTokenClient, Impersonated } from 'google-auth-library';
import { googleIdTokenHeaders, type IdTokenHeaders } from '@modules/case/infrastructure/HttpPresenceReader';

export function chatIdTokenHeaders(env: NodeJS.ProcessEnv = process.env): IdTokenHeaders {
  const targetPrincipal = env.CHAT_CALLER_SERVICE_ACCOUNT;
  if (!targetPrincipal) return googleIdTokenHeaders();
  const auth = new GoogleAuth();
  return async (audience) => {
    const caller = new Impersonated({ sourceClient: await auth.getClient(), targetPrincipal, targetScopes: [] });
    // `includeEmail`: chat-service's guard identifies the caller by the e-mail claim.
    const client = new IdTokenClient({
      targetAudience: audience,
      idTokenProvider: { fetchIdToken: (aud) => caller.fetchIdToken(aud, { includeEmail: true }) },
    });
    const h = await client.getRequestHeaders();
    return { Authorization: h.get('authorization') ?? '' };
  };
}
