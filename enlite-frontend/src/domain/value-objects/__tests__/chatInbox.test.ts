import { describe, expect, it } from 'vitest';
import type { ChatConversation } from '@domain/entities/Chat';
import {
  authorRoleOf,
  byLastActivity,
  CONVERSATION_KIND_FILTERS,
  filterInbox,
  INBOX_FILTERS,
  previewOf,
  roleCounts,
  teamInitials,
  unreadOf,
  unreadWithReceipts,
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

  it('offers all, unread and teams, all of them over case_providers only', () => {
    const items = [conversation('1', { lastSeq: 1 }), conversation('2', { kind: 'case_family', lastSeq: 1 })];
    expect(INBOX_FILTERS).toEqual(['all', 'unread', 'teams']);
    for (const filter of INBOX_FILTERS) {
      expect(filterInbox(items, filter, null, {}).map((c) => c.id)).toEqual(['1']);
    }
  });

  it('keeps the selected conversation under unread, even after it was read', () => {
    const items = [
      conversation('unread', { lastSeq: 2, readSeq: 1 }),
      conversation('open', { lastSeq: 2, readSeq: 2 }),
      conversation('read', { lastSeq: 2, readSeq: 2 }),
    ];
    expect(filterInbox(items, 'unread', 'open', {}).map((c) => c.id)).toEqual(['unread', 'open']);
    expect(filterInbox(items, 'unread', null, {}).map((c) => c.id)).toEqual(['unread']);
  });

  it('counts my read receipt before the list carries it, and nobody else\'s', () => {
    const item = conversation('1', { lastSeq: 5, readSeq: 1 });
    expect(unreadWithReceipts(item, { '1': [{ account: 'me', kind: 'read', seq: 5 }] })).toBe(0);
    expect(unreadWithReceipts(item, { '1': [{ account: 'a', kind: 'read', seq: 5 }] })).toBe(4);
    expect(unreadWithReceipts(item, { '1': [{ account: 'me', kind: 'received', seq: 5 }] })).toBe(4);
    expect(filterInbox([item], 'unread', null, { '1': [{ account: 'me', kind: 'read', seq: 5 }] })).toEqual([]);
  });

  it('takes the last two digits of the case as team initials, nothing without a number', () => {
    expect(teamInitials(1234)).toBe('34');
    expect(teamInitials(7)).toBe('7');
    expect(teamInitials(null)).toBe('');
  });

  it('counts the other participants by role, never my own account', () => {
    const item = conversation('1', {
      participants: [
        { account: 'me', role: 'staff' },
        { account: 's', role: 'staff' },
        { account: 'a', role: 'member' },
        { account: 'b', role: 'member' },
        { account: 'l', role: 'bot' },
      ],
    });
    expect(roleCounts(item)).toEqual({ member: 2, staff: 1, agent: 0, bot: 1 });
  });

  it('previews the confirmed message with the highest seq, from timeline or preview', () => {
    const message = (seq: number) => ({ seq, account: 'a', sentAt: '', clientId: null, text: 'CANARIO-134' });
    const pending = { seq: null, account: 'me', sentAt: '', clientId: 'c', text: 'CANARIO-134', status: 'pending' as const };
    expect(previewOf([message(3), message(2), pending], message(1))?.seq).toBe(3);
    expect(previewOf([message(1)], message(4))?.seq).toBe(4);
    expect(previewOf(undefined, message(4))?.seq).toBe(4);
    expect(previewOf([pending], undefined)).toBeNull();
  });
});
