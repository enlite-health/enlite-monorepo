import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronDown, X } from 'lucide-react';
import { fetchPrescreeningAnswers } from '@infrastructure/http/AdminPrescreeningAnswersApiService';
import {
  toneOf,
  visibleQuestions,
  type AnswerTone,
  type PrescreeningAnswerQuestion,
  type PrescreeningAnswersResult,
} from '@domain/entities/PrescreeningAnswers';

interface Props {
  vacancyId: string;
  workerId: string;
  workerName: string | null;
  onClose: () => void;
}

type AnsweredTone = Exclude<AnswerTone, 'pending'>;

const TONE: Record<AnsweredTone, { icon: string; badge: string; text: string; openByDefault: boolean }> = {
  ok: { icon: 'M2.5 6.5l2.5 2.5 4.5-5.5', badge: 'bg-[#e8f6ee] text-[#0b4a2d]', text: 'text-[#0b4a2d]', openByDefault: false },
  bad: { icon: 'M3 3l6 6M9 3l-6 6', badge: 'bg-[#fdecf0] text-[#8a1230]', text: 'text-[#8a1230]', openByDefault: true },
  doubt: { icon: 'M6 2v5M6 10v.01', badge: 'bg-[#fff4d9] text-[#634000]', text: 'text-[#634000]', openByDefault: true },
  neutral: { icon: 'M3 6h6', badge: 'bg-[#f6f4fa] text-[#4b4363]', text: 'text-[#4b4363]', openByDefault: false },
};

const ROW = 'grid grid-cols-[24px_1fr_16px] gap-3 items-center py-4';
const ROW_WITHOUT_BADGE = 'grid grid-cols-[1fr_16px] gap-3 items-center py-4';
const QUESTION = 'font-lexend font-medium text-[15px] leading-[22px] text-primary';

/** Pergunta, resposta e conclusão da IA. O que precisa de revisão já abre; o que cumpre fica fechado. */
export function PrescreeningAnswersModal({ vacancyId, workerId, workerName, onClose }: Props) {
  const { t } = useTranslation();
  const dialog = useRef<HTMLDialogElement>(null);
  const [result, setResult] = useState<PrescreeningAnswersResult | null>(null);

  const load = useCallback(() => {
    let alive = true;
    setResult(null);
    void fetchPrescreeningAnswers(vacancyId, workerId).then((r) => { if (alive) setResult(r); });
    return () => { alive = false; };
  }, [vacancyId, workerId]);

  useEffect(() => load(), [load]);
  // `showModal` dá de graça: foco preso, Esc, foco de volta ao botão e camada acima de tudo.
  useEffect(() => { dialog.current?.showModal(); }, []);

  return (
    <dialog
      ref={dialog}
      data-testid="answers-modal"
      aria-labelledby="answers-modal-title"
      onClose={onClose}
      onClick={(e) => { if (e.target === e.currentTarget) dialog.current?.close(); }}
      className="m-auto w-[calc(100%-32px)] max-w-[800px] max-h-[calc(100dvh-32px)] rounded-2xl bg-white p-0 text-left text-primary shadow-2xl backdrop:bg-black/50 open:flex open:flex-col overflow-hidden cursor-auto"
    >
      <header className="flex items-start justify-between gap-4 px-5 sm:px-8 pt-6 sm:pt-8 pb-5 shrink-0">
        <div className="min-w-0">
          <h2 id="answers-modal-title" className="font-poppins font-semibold text-lg leading-[26px] break-words">
            {workerName ?? t('admin.kanban.answers.button')}
          </h2>
          {(result?.source === 'SERVICE' || result?.source === 'TALENTUM') && (
            <p data-testid="answers-summary" className="font-lexend text-sm leading-[22px] text-[#4b4363]">{summaryOf(result, t)}</p>
          )}
        </div>
        <button
          type="button"
          data-testid="answers-close"
          aria-label={t('admin.kanban.answers.close')}
          onClick={() => dialog.current?.close()}
          className="shrink-0 w-9 h-9 -mt-1 -mr-2.5 rounded-full grid place-items-center hover:bg-[#f6f4fa]"
        >
          <X className="w-5 h-5" strokeWidth={1.75} aria-hidden="true" />
        </button>
      </header>
      <div className="overflow-y-auto px-5 sm:px-8 pb-5" aria-busy={result === null}>
        {result === null && <Notice testId="answers-loading">{t('admin.kanban.answers.loading')}</Notice>}
        {result?.source === 'NONE' && <Notice testId="answers-none">{t('admin.kanban.answers.none')}</Notice>}
        {result?.source === 'UNAVAILABLE' && (
          <Notice testId="answers-unavailable">
            {t('admin.kanban.answers.unavailable')}{' '}
            <button type="button" onClick={load} className="underline font-medium text-primary">{t('admin.kanban.answers.retry')}</button>
          </Notice>
        )}
        {result?.source === 'SERVICE' && <Questions result={result} />}
        {result?.source === 'TALENTUM' && result.questions.map((q) => (
          <QuestionRow key={q.questionId} position={q.position} text={q.text} answer={q.answer} openByDefault />
        ))}
        {result?.source === 'TALENTUM' && result.questions.length === 0 && (
          <Notice testId="answers-empty">{t('admin.kanban.answers.talentum.empty')}</Notice>
        )}
      </div>
    </dialog>
  );
}

type Translate = ReturnType<typeof useTranslation>['t'];
type ServiceResult = Extract<PrescreeningAnswersResult, { source: 'SERVICE' }>;
type TalentumResult = Extract<PrescreeningAnswersResult, { source: 'TALENTUM' }>;

function summaryOf(result: ServiceResult | TalentumResult, t: Translate): string {
  if (result.source === 'TALENTUM') {
    const outcome = result.verdict ? t(`admin.kanban.answers.verdict.${result.verdict}`) : t('admin.kanban.answers.talentum.noVerdict');
    return `${outcome} · ${t('admin.kanban.answers.talentum.origin')}`;
  }
  if (result.verdict) return t(`admin.kanban.answers.verdict.${result.verdict}`);
  const { stoppedAt, total } = visibleQuestions(result);
  return stoppedAt
    ? t('admin.kanban.answers.stoppedAt', { position: stoppedAt.position, total })
    : t('admin.kanban.answers.noVerdict');
}

function Notice({ testId, children }: { testId: string; children: React.ReactNode }) {
  return <p data-testid={testId} role="status" className="border-t border-[#e4e0ec] py-6 font-lexend text-sm text-[#4b4363]">{children}</p>;
}

function Questions({ result }: { result: ServiceResult }) {
  const { t } = useTranslation();
  const { answered, stoppedAt } = visibleQuestions(result);
  return (
    <>
      {answered.map((q) => <AnsweredQuestion key={q.questionId} question={q} tone={toneOf(q) as AnsweredTone} />)}
      {stoppedAt && (
        <div data-testid={`answers-q-${stoppedAt.position}`} className={`${ROW} border-t border-[#e4e0ec]`}>
          <span className="w-6 h-6 rounded-full border-[1.5px] border-dashed border-[#8b84a0]" />
          <div>
            <h3 className={QUESTION}>{stoppedAt.text}</h3>
            <p className="font-lexend text-sm leading-5 text-[#4b4363]">{t('admin.kanban.answers.pending')}</p>
          </div>
        </div>
      )}
    </>
  );
}

function AnsweredQuestion({ question: q, tone }: { question: PrescreeningAnswerQuestion; tone: AnsweredTone }) {
  const { t } = useTranslation();
  const { icon, badge, text, openByDefault } = TONE[tone];
  const label = t(`admin.kanban.answers.tone.${tone}`);
  const reason = q.grade?.motivo ?? (tone === 'doubt' ? 'engineFailure' : null);
  return (
    <QuestionRow
      position={q.position}
      text={q.text}
      answer={q.answer ?? t('admin.kanban.answers.notAvailable')}
      openByDefault={openByDefault}
      badge={
        <span role="img" aria-label={label} className={`w-6 h-6 rounded-full grid place-items-center ${badge}`}>
          <svg width="12" height="12" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={icon} /></svg>
        </span>
      }
      conclusion={
        <p data-testid="answers-conclusion" className={`mt-2.5 text-sm leading-5 ${text}`}>
          {reason ? `${label}: ${t(`admin.kanban.answers.reason.${reason}`)}` : label}
        </p>
      }
    />
  );
}

interface QuestionRowProps {
  position: number;
  text: string;
  answer: string;
  openByDefault: boolean;
  /** Ausentes no histórico da Talentum, que não tem conclusão por pergunta. */
  badge?: React.ReactNode;
  conclusion?: React.ReactNode;
}

function QuestionRow({ position, text, answer, openByDefault, badge, conclusion }: QuestionRowProps) {
  return (
    <details data-testid={`answers-q-${position}`} open={openByDefault} className="group border-t border-[#e4e0ec]">
      <summary className={`${badge ? ROW : ROW_WITHOUT_BADGE} cursor-pointer list-none [&::-webkit-details-marker]:hidden`}>
        {badge}
        <h3 className={QUESTION}>{text}</h3>
        <ChevronDown className="w-4 h-4 text-[#4b4363] transition-transform motion-reduce:transition-none group-open:rotate-180" aria-hidden="true" />
      </summary>
      <div className={`${badge ? 'pl-9' : ''} sm:pr-7 pb-5 font-lexend`}>
        <p data-testid="answers-text" className="rounded-xl bg-[#f6f4fa] px-4 py-3 text-base leading-6 whitespace-pre-wrap break-words">{answer}</p>
        {conclusion}
      </div>
    </details>
  );
}
