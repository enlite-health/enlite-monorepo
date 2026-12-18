import type { PresenceReviewItem } from '@infrastructure/http/AdminPresenceReviewApiService';

export const DASH = '—';

export function shiftLabel(i: Pick<PresenceReviewItem, 'onDate' | 'startTime' | 'endTime'>): string {
  if (!i.onDate) return DASH;
  const date = i.onDate.split('-').reverse().join('/');
  return i.startTime && i.endTime ? `${date} · ${i.startTime}–${i.endTime}` : date;
}
