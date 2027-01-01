/** One chat session per mount: created on enter, stopped (keys and messages dropped) on leave. */
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import type { ChatSession } from '@application/use-cases/chat/ChatSession';
import { ChatRefusedError } from '@domain/repositories/ChatGateway';
import { createChatSession } from '@infrastructure/chat/chatFactory';

export type ChatPageStatus = 'loading' | 'ready' | 'error' | 'forbidden';

export function useChatSession(enabled: boolean) {
  const [attempt, setAttempt] = useState(0);
  const [session, setSession] = useState<ChatSession | null>(null);
  const [status, setStatus] = useState<ChatPageStatus>('loading');

  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    let created: ChatSession | null = null;
    setStatus('loading');
    createChatSession()
      .then(async (next) => {
        // Left (or StrictMode remounted) while it was being built: close it, never start it.
        if (!alive) return next.stop();
        created = next;
        setSession(next);
        await next.start();
        if (alive) setStatus('ready');
      })
      .catch((error: unknown) => {
        if (alive) setStatus(error instanceof ChatRefusedError ? 'forbidden' : 'error');
      });
    return () => {
      alive = false;
      created?.stop();
      setSession(null);
    };
  }, [enabled, attempt]);

  const subscribe = useCallback((listener: () => void) => session?.onChange(listener) ?? (() => undefined), [session]);
  const state = useSyncExternalStore(subscribe, () => session?.getState() ?? null);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);

  return { status, state, session, retry };
}
