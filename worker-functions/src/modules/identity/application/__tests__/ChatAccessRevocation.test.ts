/** Spec 148, DF-6: the rules of "a deleted account drops out of the chat", and the handler of the late attempt. */
import { ChatAccessRevocation } from '../ChatAccessRevocation';

const UID = 'uid-synthetic';
const ROOT = '00000000-0000-0000-0000-000000000148';
const store = {
  personRootOf: jest.fn(),
  hasOtherLiveLogin: jest.fn(),
  hasLiveAccount: jest.fn(),
  recordRevokeRequested: jest.fn(),
};
const chat = { revoke: jest.fn() };
const subject = new ChatAccessRevocation(store, chat);
const noChat = new ChatAccessRevocation(store, null);

beforeEach(() => {
  store.personRootOf.mockReset().mockResolvedValue(ROOT);
  store.hasOtherLiveLogin.mockReset().mockResolvedValue(false);
  store.hasLiveAccount.mockReset().mockResolvedValue(false);
  store.recordRevokeRequested.mockReset().mockResolvedValue(undefined);
  chat.revoke.mockReset().mockResolvedValue(undefined);
});

describe('after the account is removed', () => {
  it('revokes the person', async () => {
    await subject.afterRemoval(await subject.personToRevoke(UID), UID);
    expect(store.hasOtherLiveLogin).toHaveBeenCalledWith(ROOT, UID);
    expect(chat.revoke).toHaveBeenCalledWith(ROOT);
    expect(store.recordRevokeRequested).not.toHaveBeenCalled();
  });

  it('another live login → the person is not suspended', async () => {
    store.hasOtherLiveLogin.mockResolvedValue(true);
    await subject.afterRemoval(ROOT, UID);
    expect(chat.revoke).not.toHaveBeenCalled();
    expect(store.recordRevokeRequested).not.toHaveBeenCalled();
  });

  it('chat failure → does not throw, records the request with the person only', async () => {
    chat.revoke.mockRejectedValue(new Error('chat-service POST revoke: network'));
    await expect(subject.afterRemoval(ROOT, UID)).resolves.toBeUndefined();
    expect(store.recordRevokeRequested.mock.calls).toEqual([[ROOT]]);
  });

  it('the login check fails → the request is recorded, the handler decides later', async () => {
    store.hasOtherLiveLogin.mockRejectedValue(new Error('db'));
    await expect(subject.afterRemoval(ROOT, UID)).resolves.toBeUndefined();
    expect(chat.revoke).not.toHaveBeenCalled();
    expect(store.recordRevokeRequested).toHaveBeenCalledWith(ROOT);
  });

  it('recording fails too → still does not throw', async () => {
    chat.revoke.mockRejectedValue(new Error('x'));
    store.recordRevokeRequested.mockRejectedValue(new Error('db'));
    await expect(subject.afterRemoval(ROOT, UID)).resolves.toBeUndefined();
  });

  it('login without a person → nothing', async () => {
    store.personRootOf.mockResolvedValue(null);
    await subject.afterRemoval(await subject.personToRevoke(UID), UID);
    expect(chat.revoke).not.toHaveBeenCalled();
    expect(store.recordRevokeRequested).not.toHaveBeenCalled();
  });

  it('no chat in the environment → no-op, not even a read', async () => {
    expect(await noChat.personToRevoke(UID)).toBeNull();
    await noChat.afterRemoval(ROOT, UID);
    expect(store.personRootOf).not.toHaveBeenCalled();
    expect(store.hasOtherLiveLogin).not.toHaveBeenCalled();
    expect(store.recordRevokeRequested).not.toHaveBeenCalled();
  });
});

describe('handler of chat_access.revoke_requested', () => {
  it('calls revoke', async () => {
    await subject.handleRequested({ personRoot: ROOT });
    expect(chat.revoke).toHaveBeenCalledWith(ROOT);
  });

  it('the person has a live account meanwhile → consumed, not suspended', async () => {
    store.hasLiveAccount.mockResolvedValue(true);
    await subject.handleRequested({ personRoot: ROOT });
    expect(chat.revoke).not.toHaveBeenCalled();
  });

  it('chat still down → throws, so the sweep retries', async () => {
    chat.revoke.mockRejectedValue(new Error('chat-service POST revoke: network'));
    await expect(subject.handleRequested({ personRoot: ROOT })).rejects.toThrow('network');
  });

  it('no chat in the environment → consumed', async () => {
    await expect(noChat.handleRequested({ personRoot: ROOT })).resolves.toBeUndefined();
    expect(chat.revoke).not.toHaveBeenCalled();
  });

  it('payload without the person → throws', async () => {
    await expect(subject.handleRequested({})).rejects.toThrow('without personRoot');
  });
});
