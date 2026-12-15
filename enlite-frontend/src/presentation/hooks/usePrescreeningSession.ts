import { useCallback, useEffect, useRef, useState } from 'react';
import { PrescreeningApiService } from '@infrastructure/http/PrescreeningApiService';
import {
  PrescreeningError,
  type OpenElsewhere,
  type PrescreeningLocale,
  type PrescreeningQuestion,
  type PrescreeningSessionView,
} from '@domain/entities/PrescreeningSession';
import { noticeTextKey } from '@domain/value-objects/prescreeningNotice';

export type PrescreeningView =
  | { kind: 'loading' }
  | { kind: 'notice'; session: PrescreeningSessionView; version: string } // assessment notice: no question until she accepts
  | { kind: 'update' } // the service asks for a notice version this build has no text for: no accept button, no loop
  | { kind: 'question'; session: PrescreeningSessionView; question: PrescreeningQuestion; current: number; total: number }
  | { kind: 'completed'; session: PrescreeningSessionView } // the chat stays on screen with the closing bubble (DF-41)
  | { kind: 'incomplete'; missingFields: string[] }
  | { kind: 'otherOpen'; open: OpenElsewhere }
  | { kind: 'unavailable' }
  | { kind: 'paused' }
  | { kind: 'ended'; reason: 'EXPIRED' | 'WORKER_WITHDREW' }
  | { kind: 'error' };

export type SendError = 'UPSTREAM_UNAVAILABLE' | 'GENERIC' | null;

/** Session state → view. Only the backend decides eligibility and vacancy status. */
function fromSession(s: PrescreeningSessionView): PrescreeningView {
  if (s.state === 'COMPLETED') return { kind: 'completed', session: s };
  if (s.state === 'EXPIRED') return { kind: 'ended', reason: 'EXPIRED' };
  if (s.state === 'CANCELLED') {
    return s.cancelReason === 'VACANCY_CLOSED' ? { kind: 'paused' } : { kind: 'ended', reason: 'WORKER_WITHDREW' };
  }
  // after the terminal states (a closed session never shows the notice) and before the missing-question error (the gated view has none)
  if (s.noticeRequired) {
    const version = s.noticeVersion;
    return version && noticeTextKey(version) ? { kind: 'notice', session: s, version } : { kind: 'update' };
  }
  const question = s.activeQuestion ?? s.nextQuestion;
  if (!question) return { kind: 'error' };
  // position comes from the service: the page never recomputes it (a reopened question is P1, not answered + 1)
  return { kind: 'question', session: s, question, current: question.position, total: s.total };
}

function fromStartError(e: unknown): PrescreeningView {
  if (e instanceof PrescreeningError) {
    if (e.code === 'WORKER_NOT_ELIGIBLE') return { kind: 'incomplete', missingFields: e.missingFields ?? [] };
    if (e.code === 'SESSION_IN_PROGRESS' && e.openElsewhere) return { kind: 'otherOpen', open: e.openElsewhere };
    if (e.code === 'VACANCY_CLOSED') return { kind: 'unavailable' };
  }
  return { kind: 'error' };
}

export function usePrescreeningSession(jobPostingId: string | undefined, locale: PrescreeningLocale = 'es') {
  const [view, setView] = useState<PrescreeningView>({ kind: 'loading' });
  const [submitting, setSubmitting] = useState(false);
  const [sendError, setSendError] = useState<SendError>(null);
  const busy = useRef(false); // sync guard: state is not updated between two clicks of the same tick

  const start = useCallback(
    async (opts?: { withdrawSessionId?: string }) => {
      if (!jobPostingId) return;
      setView({ kind: 'loading' });
      setSendError(null);
      try {
        setView(fromSession(await PrescreeningApiService.startSession(jobPostingId, opts?.withdrawSessionId)));
      } catch (e) {
        setView(fromStartError(e));
      }
    },
    [jobPostingId],
  );

  useEffect(() => {
    void start();
  }, [start]);

  // Shared by submit and acceptNotice. NOTICE_REQUIRED / NOTICE_VERSION_STALE: see the view again (it carries the notice to show).
  const failSend = useCallback(
    async (e: unknown) => {
      const code = e instanceof PrescreeningError ? e.code : null;
      if (code === 'VACANCY_CLOSED') setView({ kind: 'paused' });
      else if (code === 'NOTICE_REQUIRED' || code === 'NOTICE_VERSION_STALE') await start();
      else setSendError(code === 'UPSTREAM_UNAVAILABLE' ? 'UPSTREAM_UNAVAILABLE' : 'GENERIC');
    },
    [start],
  );

  const submit = useCallback(
    async (text: string): Promise<boolean> => {
      if (busy.current || view.kind !== 'question') return false;
      busy.current = true;
      setSubmitting(true);
      setSendError(null);
      try {
        setView(fromSession(await PrescreeningApiService.submitAnswer(view.session.sessionId, view.question.id, text, locale)));
        return true;
      } catch (e) {
        await failSend(e);
        return false;
      } finally {
        busy.current = false;
        setSubmitting(false);
      }
    },
    [view, locale, failSend],
  );

  /** Accepts the notice she is looking at: sends the version the view carried, never one chosen here. */
  const acceptNotice = useCallback(async (): Promise<boolean> => {
    if (busy.current || view.kind !== 'notice') return false;
    busy.current = true;
    setSubmitting(true);
    setSendError(null);
    try {
      setView(fromSession(await PrescreeningApiService.acceptNotice(view.session.sessionId, view.version)));
      return true;
    } catch (e) {
      await failSend(e);
      return false;
    } finally {
      busy.current = false;
      setSubmitting(false);
    }
  }, [view, failSend]);

  return { view, submitting, sendError, start, submit, acceptNotice };
}
