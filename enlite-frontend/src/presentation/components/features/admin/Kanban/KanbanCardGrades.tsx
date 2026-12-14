import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { fetchPrescreeningGrades } from '@infrastructure/http/AdminPrescreeningGradesApiService';
import type { PrescreeningGradesResult } from '@domain/entities/PrescreeningGrades';
import { formatInstant } from '@presentation/utils/dateTimeFormat';

interface Props {
  vacancyId: string;
  workerId: string;
  /** Injetavel so para teste de unidade; em producao e o GET do monolito. */
  load?: typeof fetchPrescreeningGrades;
}

/** Botao "Notas por pregunta" + bloco sob demanda (D-17). Mostra nota, cumple e motivo; nunca texto de resposta. */
export function KanbanCardGrades({ vacancyId, workerId, load = fetchPrescreeningGrades }: Props) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [result, setResult] = useState<PrescreeningGradesResult | null>(null);

  const toggle = (e: React.MouseEvent) => {
    e.stopPropagation();
    const next = !open;
    setOpen(next);
    if (next) {
      setResult(null);
      void load(vacancyId, workerId).then(setResult);
    }
  };

  return (
    <div className="mt-2" onClick={(e) => e.stopPropagation()}>
      <button
        data-testid="grades-button"
        type="button"
        aria-expanded={open}
        onClick={toggle}
        className="w-full text-left px-2 py-1 rounded-lg text-[10px] font-medium text-slate-600 hover:bg-slate-100 hover:text-primary transition-colors border border-transparent hover:border-slate-200"
      >
        {t('admin.kanban.grades.button')}
      </button>
      {open && (
        <div data-testid="grades-block" className="mt-1 rounded-lg bg-slate-50 p-2 text-[10px] text-slate-700">
          {result === null && <span data-testid="grades-loading">{t('admin.kanban.grades.loading')}</span>}
          {result?.source === 'NONE' && <span data-testid="grades-none">{t('admin.kanban.grades.none')}</span>}
          {result?.source === 'UNAVAILABLE' && <span data-testid="grades-unavailable">{t('admin.kanban.grades.unavailable')}</span>}
          {result?.source === 'SERVICE' && (
            <>
              {result.verdict ? (
                <div data-testid="grades-verdict" className="mb-1">
                  <div data-testid="grades-average">
                    {t('admin.kanban.grades.average')}: {result.verdict.score ?? t('admin.kanban.grades.noScore')}
                  </div>
                  <div>{t('admin.kanban.grades.cutoff')}: {result.verdict.cutoff}</div>
                  <div>{t('admin.kanban.grades.rule')}: {t(`admin.kanban.grades.rules.${result.verdict.ruleFired}`, result.verdict.ruleFired)}</div>
                  <div>{formatInstant(result.verdict.decidedAt, {}) ?? ''}</div>
                </div>
              ) : (
                <div data-testid="grades-no-verdict" className="mb-1">{t('admin.kanban.grades.noVerdict')}</div>
              )}
              <ul>
                {result.questions.map((q) => (
                  <li key={q.questionId} data-testid={`grades-q-${q.position}`}>
                    <span>{q.position}. {q.text}</span>{' '}
                    {q.grade ? (
                      <span>
                        {t('admin.kanban.grades.nota')} {q.grade.nota} · {t(`admin.kanban.grades.cumple.${q.grade.cumple}`)} · {t(`admin.kanban.grades.motivo.${q.grade.motivo}`, q.grade.motivo)}
                      </span>
                    ) : (
                      <span>{t(`admin.kanban.grades.status.${q.status}`)}</span>
                    )}
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}
    </div>
  );
}
