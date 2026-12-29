/** Without `CHAT_SERVICE_URL` the sync is off: nothing is read, nothing fails. */
import { buildChatGroupSync } from '../buildChatGroupSync';

jest.mock('@shared/logging', () => ({ logger: { info: jest.fn(), warn: jest.fn() }, reportError: jest.fn() }));

describe('buildChatGroupSync', () => {
  const untouchable = new Proxy({}, { get: () => { throw new Error('the database was touched'); } }) as never;

  it('without CHAT_SERVICE_URL the event is consumed and the daily step counts no failure', async () => {
    const sync = buildChatGroupSync(untouchable, { env: {} });

    await expect(sync.handler({ patientId: 'p1' })).resolves.toBeUndefined();
    await expect(sync.syncCountry('AR')).resolves.toBe(0);
  });

  it('with the URL, an event without patientId fails', async () => {
    const sync = buildChatGroupSync(untouchable, { env: { CHAT_SERVICE_URL: 'http://127.0.0.1:1' } });

    await expect(sync.handler({})).rejects.toThrow('patientId');
  });
});
