/** Read = the conversation is open and the tab is visible. */
import { useEffect } from 'react';
import type { ChatSession } from '@application/use-cases/chat/ChatSession';

/** `ready` = attached and online; `lastSeq` marks again when something arrives. */
export function useReadOnVisible(session: ChatSession, conversationId: string, ready: boolean, lastSeq: number): void {
  useEffect(() => {
    if (!ready) return;
    const mark = () => {
      if (document.visibilityState === 'visible') session.markRead(conversationId);
    };
    mark();
    document.addEventListener('visibilitychange', mark);
    return () => document.removeEventListener('visibilitychange', mark);
  }, [session, conversationId, ready, lastSeq]);
}
