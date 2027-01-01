/** D3: with a caller account, the token is minted as it, with the e-mail claim chat-service's guard reads. */
import { GoogleAuth, Impersonated, OAuth2Client } from 'google-auth-library';
import { chatIdTokenHeaders } from '../chatIdToken';

describe('chatIdTokenHeaders', () => {
  afterEach(() => jest.restoreAllMocks());

  it('mints the ID token as CHAT_CALLER_SERVICE_ACCOUNT, e-mail included', async () => {
    jest.spyOn(GoogleAuth.prototype, 'getClient').mockResolvedValue(new OAuth2Client() as never);
    const minted: unknown[] = [];
    jest.spyOn(Impersonated.prototype, 'fetchIdToken').mockImplementation(async function (this: Impersonated, aud, opts) {
      minted.push([this.getTargetPrincipal(), aud, opts]);
      return 'h.e30.s';
    });

    const headers = chatIdTokenHeaders({ CHAT_CALLER_SERVICE_ACCOUNT: 'chat-orders@p.iam.gserviceaccount.com' });

    await expect(headers('https://chat.test')).resolves.toEqual({ Authorization: 'Bearer h.e30.s' });
    expect(minted).toEqual([['chat-orders@p.iam.gserviceaccount.com', 'https://chat.test', { includeEmail: true }]]);
  });
});
