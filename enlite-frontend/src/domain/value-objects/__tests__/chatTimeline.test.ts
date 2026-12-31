import { describe, expect, it } from 'vitest';
import type { ChatMessage, PendingChatMessage } from '@domain/entities/Chat';
import { deliveryOf, mergeBySeq, pendingToResend } from '../chatTimeline';

const message = (seq: number, clientId: string | null = null, account = 'me'): ChatMessage => ({
  seq,
  account,
  clientId,
  sentAt: '2026-12-30T10:00:00.000Z',
  text: `CANARIO-134 ${seq}`,
});
const pending = (clientId: string, status: PendingChatMessage['status'] = 'pending'): PendingChatMessage => ({
  seq: null,
  account: 'me',
  clientId,
  status,
  sentAt: '2026-12-30T10:00:00.000Z',
  text: `CANARIO-134 ${clientId}`,
});

describe('mergeBySeq', () => {
  it('orders by seq, keeps each seq once and leaves pending at the end', () => {
    const merged = mergeBySeq([message(3), pending('p')], [message(1), message(3)]);
    expect(merged.map((e) => e.seq)).toEqual([1, 3, null]);
  });

  it('replaces the pending message by the engine one of the same clientId', () => {
    expect(mergeBySeq([pending('a')], [message(1, 'a')])).toEqual([message(1, 'a')]);
  });

  it('does not let another account take a pending message down', () => {
    expect(mergeBySeq([pending('a')], [message(1, 'a', 'other')])).toHaveLength(2);
  });
});

describe('pendingToResend', () => {
  it('returns only what is pending and not in the history', () => {
    const list = [pending('a'), pending('b'), pending('c', 'failed')];
    expect(pendingToResend(list, [message(1, 'a')]).map((p) => p.clientId)).toEqual(['b']);
  });
});

describe('deliveryOf', () => {
  it('is sent without receipts, then received, then read', () => {
    const received = { account: 'other', kind: 'received' as const, seq: 2 };
    expect(deliveryOf(message(2), [], 'me')).toBe('sent');
    expect(deliveryOf(message(2), [received], 'me')).toBe('received');
    expect(deliveryOf(message(2), [received, { ...received, kind: 'read' }], 'me')).toBe('read');
    expect(deliveryOf(message(3), [received], 'me')).toBe('sent');
  });

  it('does not count a receipt of my own account as read', () => {
    expect(deliveryOf(message(1), [{ account: 'me', kind: 'read', seq: 1 }], 'me')).toBe('sent');
  });
});
