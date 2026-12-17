import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, Navigate, useNavigate, useParams } from 'react-router-dom';
import { Heading } from '@presentation/components/atoms/Heading';
import { Text } from '@presentation/components/atoms/Text';
import { Logo } from '@presentation/components/shared/Logo';
import { useAuth } from '@presentation/hooks/useAuth';
import type { PrescreeningLocale, PrescreeningSessionView } from '@domain/entities/PrescreeningSession';
import { usePrescreeningSession } from '@presentation/hooks/usePrescreeningSession';
import { IncompleteRegistrationModal } from './components/IncompleteRegistrationModal';
import { PrescreeningInProgressNotice } from './components/PrescreeningInProgressNotice';
import { PrescreeningNotice } from './components/PrescreeningNotice';
import { PrescreeningNoticeAccept } from './components/PrescreeningNoticeAccept';
import { ChatEntry } from './components/chat/ChatEntry';
import { ChatScreen } from './components/chat/ChatScreen';
import type { LocalCrisis, LocalDeviation } from './components/chat/chatTimeline';
import { useChatStrip } from './components/chat/useChatStrip';

const Spinner = ({ testId }: { testId?: string }) => (
  <div data-testid={testId} className="flex items-center justify-center py-12">
    <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary" />
  </div>
);

export default function PrescreeningPage() {
  const { t } = useTranslation();
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { isAuthenticated, isLoading, user } = useAuth();
  // The hook starts a session on mount: it must not run for a visitor who is about to be redirected.
  if (isLoading) {
    return <div className="min-h-screen flex items-center justify-center bg-background"><Spinner /></div>;
  }
  if (!isAuthenticated) {
    return <Navigate to={`/login?next=${encodeURIComponent(`/vacantes/${id}/prescreening`)}`} replace />;
  }
  // key: changing vacancy on the same route (history, onOpenOther) must start clean, not keep the previous zone/state.
  return <PrescreeningAuthed key={id} jobPostingId={id} onHome={() => navigate('/')} onOpenOther={(jobId) => navigate(`/vacantes/${jobId}/prescreening`)} title={t('prescreening.title')} userName={user?.name} />;
}

function PrescreeningAuthed({ jobPostingId, onHome, onOpenOther, title, userName }: { jobPostingId?: string; onHome: () => void; onOpenOther: (jobPostingId: string) => void; title: string; userName?: string }) {
  const { t, i18n } = useTranslation();
  const locale: PrescreeningLocale = i18n.language === 'pt-BR' ? 'pt-BR' : 'es';
  const { view, submitting, sendError, start, submit, acceptNotice } = usePrescreeningSession(jobPostingId, locale);
  const [withdrawing, setWithdrawing] = useState(false);
  const [entered, setEntered] = useState(false);
  // Memory only, never persisted: what she said and the service's speech live here and nowhere else (DF-38, DF-47).
  const [localDeviations, setLocalDeviations] = useState<ReadonlyMap<number, LocalDeviation>>(new Map());
  const [crises, setCrises] = useState<readonly LocalCrisis[]>([]);
  const lastText = useRef('');
  const strip = useChatStrip(jobPostingId, view.kind === 'question' || view.kind === 'completed');
  const firstName = userName?.trim().split(/\s+/)[0] || null;
  const answered = view.kind === 'question' ? view.session : null; // a new object per service response
  useEffect(() => {
    const text = lastText.current;
    if (!answered || !text) return;
    lastText.current = '';
    const { intent, turnSeq, speech, history } = answered;
    if (intent === 'CRISIS') setCrises((c) => [...c, { after: history[history.length - 1]?.seq ?? 0, text }]);
    else if (turnSeq != null && intent !== 'ANSWER') setLocalDeviations((m) => new Map(m).set(turnSeq, { text, speech }));
  }, [answered]);
  const send = (text: string) => {
    lastText.current = text;
    return submit(text);
  };
  const chat = (session: PrescreeningSessionView) => (
    <ChatScreen
      session={session}
      firstName={firstName}
      localDeviations={localDeviations}
      crises={crises}
      strip={strip}
      submitting={submitting}
      sendError={sendError}
      onSend={send}
      onBack={onHome}
    />
  );
  const otherCta = { label: t('prescreening.otherCta'), onClick: onHome, testId: 'prescreening-other-cta' };

  const inChat = (view.kind === 'question' && (entered || view.session.answered > 0 || view.session.history.length > 0)) || view.kind === 'completed';
  const body = (() => {
    switch (view.kind) {
      case 'loading':
        return <Spinner testId="prescreening-loading" />;
      case 'notice':
        return <PrescreeningNoticeAccept version={view.version} accepting={submitting} failed={sendError !== null} onAccept={() => void acceptNotice()} />;
      case 'update':
        return <PrescreeningNotice testId="prescreening-update" title={t('prescreening.notice.update.title')} body={t('prescreening.notice.update.body')} />;
      case 'question':
        if (!entered && view.session.answered === 0 && view.session.history.length === 0) {
          return <ChatEntry strip={strip} onStart={() => setEntered(true)} />;
        }
        return chat(view.session);
      case 'completed':
        // Same position and type as the question's chat: React keeps its state, so the closing bubble comes after "Escribiendo…".
        return chat(view.session);
      case 'incomplete':
        return <IncompleteRegistrationModal missingFields={view.missingFields} onClose={onHome} closeOnNavigate={false} />;
      case 'unavailable':
        return <PrescreeningNotice testId="prescreening-unavailable" title={t('prescreening.unavailable.title')} body={t('prescreening.unavailable.body')} action={otherCta} />;
      case 'paused':
        return <PrescreeningNotice testId="prescreening-paused" title={t('prescreening.paused.title')} body={t('prescreening.paused.body')} action={otherCta} />;
      case 'ended':
        return (
          <PrescreeningNotice
            testId="prescreening-ended"
            title={t('prescreening.ended.title')}
            body={t('prescreening.ended.body')}
            action={{ label: t('prescreening.restart'), onClick: () => void start(), testId: 'prescreening-restart' }}
          />
        );
      case 'otherOpen': {
        const { open } = view;
        return (
          <PrescreeningInProgressNotice
            open={open}
            withdrawing={withdrawing}
            onContinue={() => onOpenOther(open.jobPostingId)}
            onWithdraw={() => {
              setWithdrawing(true);
              void Promise.resolve(start({ withdrawSessionId: open.sessionId })).finally(() => setWithdrawing(false));
            }}
          />
        );
      }
      default:
        return (
          <PrescreeningNotice
            testId="prescreening-error"
            title={t('prescreening.error.title')}
            body={t('prescreening.error.body')}
            action={{ label: t('prescreening.retry'), onClick: () => void start(), testId: 'prescreening-retry' }}
          />
        );
    }
  })();

  // The chat is a full-screen shell with its own header: no page header, title or footer around it (RF-1).
  if (inChat) return <div data-testid="prescreening-page">{body}</div>;

  // Entry screen: Enlite header and footer only from `md` up, so the phone shows just the invitation.
  const onEntry = view.kind === 'question';
  const chrome = onEntry ? 'hidden md:flex' : 'flex';
  return (
    <div data-testid="prescreening-page" className="min-h-screen bg-background flex flex-col">
      <header className={`${chrome} items-center justify-between px-6 lg:px-[120px] py-6 border-b border-[#eceff1]`}>
        <Link to="/" aria-label="Enlite"><Logo className="h-9 w-36" /></Link>
      </header>
      <main className="flex-1 px-6 lg:px-[120px] py-8 lg:py-10">
        {view.kind !== 'question' && <Heading level={1} weight="semibold" color="primary" className="mb-6">{title}</Heading>}
        {body}
      </main>
      <footer className={`${chrome} border-t border-[#eceff1] px-6 lg:px-[120px] py-8 flex-col items-center gap-2`}>
        <Logo className="h-7 w-28" />
        <Text size="xs" color="muted" className="text-center">{t('publicVacancy.footer.tagline')}</Text>
      </footer>
    </div>
  );
}
