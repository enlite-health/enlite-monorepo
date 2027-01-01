/** "Writing" shows for 5 s after the last signal of another account and goes away when its message arrives. */
import { useEffect, useState } from 'react';
import type { ChatState } from '@application/use-cases/chat/ChatSession';
import type { ChatTimelineEntry } from '@domain/entities/Chat';

const TYPING_MS = 5000;

export function useTypingIndicator(
  signal: ChatState['typing'][string] | undefined,
  myAccount: string,
  timeline: ChatTimelineEntry[],
): boolean {
  const countFrom = (account: string) => timeline.filter((e) => e.account === account).length;
  const [active, setActive] = useState<{ account: string; count: number } | null>(null);

  useEffect(() => {
    if (!signal || signal.account === myAccount) return;
    const left = TYPING_MS - (Date.now() - Date.parse(signal.at));
    if (left <= 0) return;
    setActive({ account: signal.account, count: countFrom(signal.account) });
    const timer = setTimeout(() => setActive(null), left);
    return () => clearTimeout(timer);
    // Only a new signal restarts it; a new message is compared on render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signal, myAccount]);

  return active !== null && countFrom(active.account) === active.count;
}
