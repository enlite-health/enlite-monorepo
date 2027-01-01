import { describe, expect, it, vi } from 'vitest';
import { ChatCipher } from '../ChatCipher';

/** Generated once with `test/engine/client-cipher.mjs` of the chat service (the reference client). Test key only. */
const VECTOR = {
  key: 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=',
  enc: 'mqHuqIp6F2xuz1vMYgOK1GTJDCReEj5KGcxTMSH3QC/6S+0tRUJ8vMuFVMdTJQ==',
  topic: 'grpCANARY',
  account: 'AAAAAAAAAAA',
  text: 'CANARIO-134 vector',
};

const cipher = () => new ChatCipher(async () => ({ currentVersion: 1, keys: [{ version: 1, key: VECTOR.key }] }));

describe('ChatCipher', () => {
  it('opens the vector of the reference client', async () => {
    expect(await cipher().open(VECTOR.enc, VECTOR.topic, VECTOR.account, 1)).toBe(VECTOR.text);
  });

  it('refuses the same vector under another topic', async () => {
    expect(await cipher().open(VECTOR.enc, 'grpOTHER', VECTOR.account, 1)).toBeNull();
  });

  it('seals what it opens, and asks once for a version it does not have', async () => {
    const fetchKeys = vi.fn(async () => ({ currentVersion: 1, keys: [{ version: 1, key: VECTOR.key }] }));
    const own = new ChatCipher(fetchKeys);
    const { enc, version } = await own.seal('CANARIO-134 round trip', 'grpCANARY', 'AAAAAAAAAAA');
    expect(await own.open(enc, 'grpCANARY', 'AAAAAAAAAAA', version)).toBe('CANARIO-134 round trip');
    expect(await own.open(enc, 'grpCANARY', 'AAAAAAAAAAA', 9)).toBeNull();
    expect(await own.open(enc, 'grpCANARY', 'AAAAAAAAAAA', 9)).toBeNull();
    expect(fetchKeys).toHaveBeenCalledTimes(2);
  });
});
