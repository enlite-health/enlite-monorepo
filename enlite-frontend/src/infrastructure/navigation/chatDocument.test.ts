import { afterEach, describe, expect, it, vi } from 'vitest';
import { isChatPath } from './chatDocument';

describe('isChatPath', () => {
  it.each(['/admin/chat', '/admin/chat/', '/ADMIN/Chat'])('%s is the chat', (path) => {
    expect(isChatPath(path)).toBe(true);
  });

  it.each(['/admin', '/admin/chats', '/admin/chat/x', '/admin/patient-chat-roles', '/chat'])('%s is not', (path) => {
    expect(isChatPath(path)).toBe(false);
  });
});

describe('documentStartedOnChat', () => {
  afterEach(() => window.history.pushState({}, '', '/'));

  it.each([['/admin/chat?c=1', true], ['/admin', false]])('loaded on %s is %s, and stays so', async (url, expected) => {
    window.history.pushState({}, '', url);
    vi.resetModules();
    const loaded = await import('./chatDocument');
    window.history.pushState({}, '', '/elsewhere');

    expect(loaded.documentStartedOnChat).toBe(expected);
  });
});
