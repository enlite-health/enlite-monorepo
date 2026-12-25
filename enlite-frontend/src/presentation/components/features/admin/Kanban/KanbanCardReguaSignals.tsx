/**
 * KanbanCardReguaSignals — chip do sinal do recrutador da régua (spec 123, DF-14) + ações.
 * Não move coluna e não mostra contato (DF-25). Contraste AAA: texto amber-900 sobre amber-50 e
 * slate-900 sobre branco (≥ 7:1).
 */
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  REGUA_SIGNAL_ACTIONS,
  type ReguaSignal,
  type ReguaSignalResolution,
} from '@domain/entities/ReguaSignal';

export interface KanbanCardReguaSignalsProps {
  signals: readonly ReguaSignal[];
  /** Ausente = só o chip, sem botões. Rejeitar a promessa mostra o erro e reabilita. */
  onResolve?: (signalId: string, resolution: ReguaSignalResolution) => Promise<void> | void;
}

export function KanbanCardReguaSignals({ signals, onResolve }: KanbanCardReguaSignalsProps) {
  const { t } = useTranslation();
  const [pending, setPending] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);

  const resolve = async (signalId: string, resolution: ReguaSignalResolution) => {
    if (!onResolve) return;
    setPending(signalId);
    setFailed(null);
    try {
      await onResolve(signalId, resolution);
    } catch {
      setFailed(signalId);
    } finally {
      setPending(null);
    }
  };

  return (
    <>
      {signals.map((s) => (
        <div key={s.id} className="mt-2 flex flex-col gap-1" data-testid={`regua-signal-${s.id}`}>
          <span
            data-testid={`regua-signal-chip-${s.id}`}
            className="inline-block self-start px-1.5 py-0.5 rounded-full text-[10px] font-medium bg-amber-50 text-amber-900"
          >
            {t(`admin.kanban.reguaSignal.kind.${s.kind}`)}
          </span>
          {onResolve && (
            <div className="flex flex-wrap gap-1">
              {REGUA_SIGNAL_ACTIONS[s.kind].map((resolution) => (
                <button
                  key={resolution}
                  type="button"
                  data-testid={`regua-signal-action-${s.id}-${resolution}`}
                  disabled={pending === s.id}
                  onClick={(e) => { e.stopPropagation(); void resolve(s.id, resolution); }}
                  className="px-2 py-1 rounded-lg text-[10px] font-medium text-slate-900 bg-white border border-slate-400 hover:bg-slate-100 transition-colors disabled:opacity-60 disabled:cursor-not-allowed"
                >
                  {t(`admin.kanban.reguaSignal.action.${resolution}`)}
                </button>
              ))}
            </div>
          )}
          {failed === s.id && (
            <span data-testid={`regua-signal-error-${s.id}`} className="text-[10px] text-red-900">
              {t('admin.kanban.reguaSignal.error')}
            </span>
          )}
        </div>
      ))}
    </>
  );
}
