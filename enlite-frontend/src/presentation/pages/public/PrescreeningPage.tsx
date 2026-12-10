import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, Navigate, useNavigate, useParams } from 'react-router-dom';
import { Heading } from '@presentation/components/atoms/Heading';
import { Text } from '@presentation/components/atoms/Text';
import { Logo } from '@presentation/components/shared/Logo';
import { useAuth } from '@presentation/hooks/useAuth';
import { usePrescreeningSession } from '@presentation/hooks/usePrescreeningSession';
import { IncompleteRegistrationModal } from './components/IncompleteRegistrationModal';
import { PrescreeningInProgressNotice } from './components/PrescreeningInProgressNotice';
import { PrescreeningNotice } from './components/PrescreeningNotice';
import { PrescreeningQuestionForm } from './components/PrescreeningQuestionForm';

const Spinner = ({ testId }: { testId?: string }) => (
  <div data-testid={testId} className="flex items-center justify-center py-12">
    <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary" />
  </div>
);

export default function PrescreeningPage() {
  const { t } = useTranslation();
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { isAuthenticated, isLoading } = useAuth();
  // The hook starts a session on mount: it must not run for a visitor who is about to be redirected.
  if (isLoading) {
    return <div className="min-h-screen flex items-center justify-center bg-background"><Spinner /></div>;
  }
  if (!isAuthenticated) {
    return <Navigate to={`/login?next=${encodeURIComponent(`/vacantes/${id}/prescreening`)}`} replace />;
  }
  return <PrescreeningAuthed jobPostingId={id} onHome={() => navigate('/')} onOpenOther={(jobId) => navigate(`/vacantes/${jobId}/prescreening`)} title={t('prescreening.title')} />;
}

function PrescreeningAuthed({ jobPostingId, onHome, onOpenOther, title }: { jobPostingId?: string; onHome: () => void; onOpenOther: (jobPostingId: string) => void; title: string }) {
  const { t } = useTranslation();
  const { view, submitting, sendError, start, submit } = usePrescreeningSession(jobPostingId);
  const [withdrawing, setWithdrawing] = useState(false);
  const otherCta = { label: t('prescreening.otherCta'), onClick: onHome, testId: 'prescreening-other-cta' };

  const body = (() => {
    switch (view.kind) {
      case 'loading':
        return <Spinner testId="prescreening-loading" />;
      case 'question':
        return (
          <PrescreeningQuestionForm
            current={view.current}
            total={view.total}
            questionText={view.question.text}
            submitting={submitting}
            sendError={sendError}
            onSubmit={submit}
          />
        );
      case 'completed':
        return <PrescreeningNotice testId="prescreening-completed" title={t('prescreening.completed.title')} body={t('prescreening.completed.body')} />;
      case 'incomplete':
        return <IncompleteRegistrationModal missingFields={view.missingFields} onClose={onHome} />;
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

  return (
    <div data-testid="prescreening-page" className="min-h-screen bg-background flex flex-col">
      <header className="flex items-center justify-between px-6 lg:px-[120px] py-6 border-b border-[#eceff1]">
        <Link to="/" aria-label="Enlite"><Logo className="h-9 w-36" /></Link>
      </header>
      <main className="flex-1 px-6 lg:px-[120px] py-8 lg:py-10">
        <Heading level={1} weight="semibold" color="primary" className="mb-6">{title}</Heading>
        {body}
      </main>
      <footer className="border-t border-[#eceff1] px-6 lg:px-[120px] py-8 flex flex-col items-center gap-2">
        <Logo className="h-7 w-28" />
        <Text size="xs" color="muted" className="text-center">{t('publicVacancy.footer.tagline')}</Text>
      </footer>
    </div>
  );
}
