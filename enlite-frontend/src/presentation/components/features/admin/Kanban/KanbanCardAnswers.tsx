import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useHasCell } from '@presentation/hooks/useCellAccess';
import { PrescreeningAnswersModal } from './PrescreeningAnswersModal';

interface Props {
  vacancyId: string;
  workerId: string;
  workerName: string | null;
}

/** Botão "Ver respuestas": só existe para quem tem `prescreening_answers:read`. */
export function KanbanCardAnswers({ vacancyId, workerId, workerName }: Props) {
  const { t } = useTranslation();
  const canRead = useHasCell('prescreening_answers', 'read');
  const [open, setOpen] = useState(false);
  if (!canRead) return null;

  // O card é arrastável e clicável: nada que acontece na modal pode chegar até ele.
  const stop = (e: React.SyntheticEvent) => e.stopPropagation();
  return (
    <div className="mt-2" onClick={stop} onPointerDown={stop} onKeyDown={stop}>
      <button
        data-testid="answers-button"
        type="button"
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
        className="w-full text-left px-2 py-1 rounded-lg text-[10px] font-medium text-slate-600 hover:bg-slate-100 hover:text-primary transition-colors border border-transparent hover:border-slate-200"
      >
        {t('admin.kanban.answers.button')}
      </button>
      {open && <PrescreeningAnswersModal vacancyId={vacancyId} workerId={workerId} workerName={workerName} onClose={() => setOpen(false)} />}
    </div>
  );
}
