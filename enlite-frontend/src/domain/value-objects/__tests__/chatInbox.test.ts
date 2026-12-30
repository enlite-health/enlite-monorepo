import { describe, expect, it } from 'vitest';
import type { ChatConversation } from '@domain/entities/Chat';
import {
  authorRoleOf,
  byLastActivity,
  CONVERSATION_KIND_FILTERS,
  unreadOf,
  visibleConversations,
} from '../chatInbox';

const conversation = (id: string, over: Partial<ChatConversation> = {}): ChatConversation => ({
  id,
  kind: 'case_providers',
  state: 'open',
  canWrite: true,
  externalRef: null,
  ready: true,
  participants: [{ account: 'a', role: 'member' }],
  lastActivityAt: null,
  lastSeq: 0,
  readSeq: 0,
  myAccount: 'me',
  ...over,
});

describe('chatInbox', () => {
  it('shows only the chosen kind, and the only filter is case_providers', () => {
    const items = [conversation('1'), conversation('2', { kind: 'case_family' })];
    expect(CONVERSATION_KIND_FILTERS).toEqual(['case_providers']);
    expect(visibleConversations(items, CONVERSATION_KIND_FILTERS[0]).map((c) => c.id)).toEqual(['1']);
  });

  it('sorts by most recent activity, no activity last, ties by id', () => {
    const items = [
      conversation('d'),
      conversation('c'),
      conversation('b', { lastActivityAt: '2026-12-29T10:00:00.000Z' }),
      conversation('a', { lastActivityAt: '2026-12-30T10:00:00.000Z' }),
    ];
    expect(items.sort(byLastActivity).map((c) => c.id)).toEqual(['a', 'b', 'c', 'd']);
  });

  it('counts unread and never goes below zero', () => {
    expect(unreadOf(conversation('1', { lastSeq: 5, readSeq: 2 }))).toBe(3);
    expect(unreadOf(conversation('1', { lastSeq: 2, readSeq: 5 }))).toBe(0);
  });

  it('gives the role of the author, or null for who already left', () => {
    expect(authorRoleOf(conversation('1'), 'a')).toBe('member');
    expect(authorRoleOf(conversation('1'), 'gone')).toBeNull();
  });
});
