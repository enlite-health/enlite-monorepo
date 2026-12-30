import { afterEach, describe, expect, it, vi } from 'vitest';
import { ChatKeyUnavailableError, ChatOfflineError, ChatRefusedError } from '@domain/repositories/ChatGateway';
import { ChatServiceApi } from '../ChatServiceApi';

const answer = (status: number, body: unknown = {}) =>
  vi.fn(async () => new Response(JSON.stringify(body), { status }));
const api = () => new ChatServiceApi('https://chat.test/', async () => 'token');

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('ChatServiceApi', () => {
  it('lists the conversations with the ID token', async () => {
    const fetch = answer(200, { conversations: [{ id: 'c1' }] });
    vi.stubGlobal('fetch', fetch);
    expect(await api().conversations()).toEqual([{ id: 'c1' }]);
    expect(fetch).toHaveBeenCalledWith('https://chat.test/v1/me/conversations', { headers: { Authorization: 'Bearer token' } });
  });

  it('403 on the directory is a refusal; other failures are not', async () => {
    vi.stubGlobal('fetch', answer(403));
    await expect(api().conversations()).rejects.toBeInstanceOf(ChatRefusedError);
    vi.stubGlobal('fetch', answer(500));
    await expect(api().conversations()).rejects.toBeInstanceOf(ChatOfflineError);
  });

  it.each([403, 503])('%i on the key route means no key', async (status) => {
    vi.stubGlobal('fetch', answer(status));
    await expect(api().keys('c1')).rejects.toBeInstanceOf(ChatKeyUnavailableError);
  });

  it('a network failure is offline', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new TypeError('down'))));
    await expect(api().keys('c1')).rejects.toBeInstanceOf(ChatOfflineError);
  });
});
