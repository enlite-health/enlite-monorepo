import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ADJUSTMENT_REASONS, AdminPresenceReviewApiService, type AdjustmentReason } from '@infrastructure/http/AdminPresenceReviewApiService';
import { Combobox } from '@presentation/components/atoms/Combobox';
import { adjustmentErrorKey } from './presenceReviewErrors';

/** Teto do trecho ajustado e do texto livre (spec 126 §7): a tela valida, o servidor valida de novo. */
const MAX_ADJUSTMENT_HOURS = 16;
const NOTE_MAX = 280;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HOUR_MS = 3_600_000;

interface AdjustmentForm {
  occurrenceId: string;
  slotId: string;
  workerId: string;
  country: string;
  onDate: string;
  from: string;
  to: string;
  reason: AdjustmentReason;
  note: string;
}

/** Primeiro problema do formulário como sufixo de chave i18n (`adminPresenceTime.validation.*`), ou `null` se pode enviar. */
function validateAdjustment(f: AdjustmentForm): string | null {
  if (![f.occurrenceId, f.slotId, f.workerId].every((v) => UUID.test(v.trim()))) return 'invalidId';
  if (!f.country) return 'missingCountry';
  if (!f.onDate) return 'missingDate';
  const from = Date.parse(f.from);
  const to = Date.parse(f.to);
  if (Number.isNaN(from) || Number.isNaN(to)) return 'missingTime';
  if (to <= from) return 'inverted';
  if (to - from > MAX_ADJUSTMENT_HOURS * HOUR_MS) return 'tooLong';
  if (f.reason === 'OTHER' && f.note.trim() === '') return 'noteRequired';
  return null;
}

interface Props {
  /** Países do escopo do ator (contrato de autorização). */
  countries: readonly string[];
  onLancado: () => void;
  onCancelar: () => void;
}

const FIELD = 'min-h-[44px] w-full rounded-lg border-2 border-[#595959] bg-white px-3 text-sm text-[#1A1A1A]';
const LABEL = 'flex flex-col gap-1 text-sm font-medium text-[#262626]';

/**
 * "Lançar ajuste" (spec 126 §7.4): a coordenação corrige a hora de uma ocorrência. Só abre para quem tem `presence_time:request` (a página decide).
 * Nasce PENDENTE: outra pessoa aprova. O uid do solicitante é o do token, nunca vai no corpo. O texto livre só existe com `OTHER` e leva aviso de saúde.
 * `adjustmentId` é gerado UMA vez por abertura: reenviar o mesmo envio não duplica.
 */
export function AdjustmentDialog({ countries, onLancado, onCancelar }: Props): JSX.Element {
  const { t } = useTranslation();
  const titleId = useId();
  const firstRef = useRef<HTMLInputElement>(null);
  const adjustmentId = useRef(crypto.randomUUID());
  const [form, setForm] = useState<AdjustmentForm>({
    occurrenceId: '', slotId: '', workerId: '', country: countries[0] ?? '', onDate: '', from: '', to: '', reason: 'FORGOT_CHECK_IN', note: '',
  });
  const [enviando, setEnviando] = useState(false);
  const [erroKey, setErroKey] = useState<string | null>(null);
  const set = <K extends keyof AdjustmentForm>(k: K, v: AdjustmentForm[K]) => setForm((p) => ({ ...p, [k]: v }));
  const problema = validateAdjustment(form);

  useEffect(() => {
    firstRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCancelar();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onCancelar]);

  const enviar = async () => {
    if (problema) return;
    setEnviando(true);
    setErroKey(null);
    try {
      await AdminPresenceReviewApiService.requestAdjustment({
        adjustmentId: adjustmentId.current,
        occurrenceId: form.occurrenceId.trim(),
        slotId: form.slotId.trim(),
        workerId: form.workerId.trim(),
        country: form.country,
        onDate: form.onDate,
        adjustedFrom: new Date(form.from).toISOString(),
        adjustedTo: new Date(form.to).toISOString(),
        reason: form.reason,
        note: form.reason === 'OTHER' ? form.note.trim() : null,
      });
      onLancado();
    } catch (err) {
      setErroKey(adjustmentErrorKey(err));
    } finally {
      setEnviando(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-black/50 p-4">
      <div role="dialog" aria-modal="true" aria-labelledby={titleId} data-testid="adjustment-dialog" className="max-h-full w-full max-w-lg overflow-y-auto rounded-[20px] bg-white p-5 shadow-xl">
        <h2 id={titleId} className="text-lg font-semibold text-[#1A1A1A]">{t('adminPresenceTime.dialog.title')}</h2>
        <p className="mt-1 text-sm text-[#404040]">{t('adminPresenceTime.dialog.help')}</p>
        <div className="mt-3 space-y-3">
          <label className={LABEL}>
            {t('adminPresenceTime.dialog.occurrence')}
            <input ref={firstRef} data-testid="adjustment-occurrence" className={FIELD} value={form.occurrenceId} onChange={(e) => set('occurrenceId', e.target.value)} />
          </label>
          <label className={LABEL}>
            {t('adminPresenceTime.dialog.slot')}
            <input data-testid="adjustment-slot" className={FIELD} value={form.slotId} onChange={(e) => set('slotId', e.target.value)} />
          </label>
          <label className={LABEL}>
            {t('adminPresenceTime.dialog.worker')}
            <input data-testid="adjustment-worker" className={FIELD} value={form.workerId} onChange={(e) => set('workerId', e.target.value)} />
          </label>
          <div className={LABEL}>
            {t('adminPresenceTime.dialog.country')}
            <Combobox
              data-testid="adjustment-country"
              aria-label={t('adminPresenceTime.dialog.country')}
              options={countries.map((c) => ({ value: c, label: c }))}
              value={form.country}
              onChange={(v) => set('country', v)}
            />
          </div>
          <label className={LABEL}>
            {t('adminPresenceTime.dialog.onDate')}
            <input type="date" data-testid="adjustment-date" className={FIELD} value={form.onDate} onChange={(e) => set('onDate', e.target.value)} />
          </label>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className={LABEL}>
              {t('adminPresenceTime.dialog.from')}
              <input type="datetime-local" data-testid="adjustment-from" className={FIELD} value={form.from} onChange={(e) => set('from', e.target.value)} />
            </label>
            <label className={LABEL}>
              {t('adminPresenceTime.dialog.to')}
              <input type="datetime-local" data-testid="adjustment-to" className={FIELD} value={form.to} onChange={(e) => set('to', e.target.value)} />
            </label>
          </div>
          <div className={LABEL}>
            {t('adminPresenceTime.dialog.reason')}
            <Combobox
              data-testid="adjustment-reason"
              aria-label={t('adminPresenceTime.dialog.reason')}
              options={ADJUSTMENT_REASONS.map((r) => ({ value: r, label: t(`adminPresenceTime.reasons.${r}`) }))}
              value={form.reason}
              onChange={(v) => set('reason', v as AdjustmentReason)}
            />
          </div>
          {form.reason === 'OTHER' && (
            <div className={LABEL}>
              <label htmlFor={`${titleId}-note`}>{t('adminPresenceTime.dialog.note')}</label>
              <textarea
                id={`${titleId}-note`}
                data-testid="adjustment-note"
                className={`${FIELD} py-2`}
                rows={3}
                maxLength={NOTE_MAX}
                value={form.note}
                onChange={(e) => set('note', e.target.value)}
              />
              <span data-testid="adjustment-note-counter" className="text-xs text-[#404040]">{form.note.length}/{NOTE_MAX}</span>
              <p data-testid="adjustment-health-warning" className="text-xs font-medium text-[#7A0C0C]">{t('adminPresenceTime.dialog.healthWarning')}</p>
            </div>
          )}
        </div>
        {problema && <p data-testid="adjustment-hint" className="mt-2 text-xs text-[#404040]">{t(`adminPresenceTime.validation.${problema}`)}</p>}
        {erroKey && <p role="alert" data-testid="adjustment-error" className="mt-2 text-sm font-medium text-[#7A0C0C]">{t(erroKey)}</p>}
        <div className="mt-4 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <button type="button" data-testid="adjustment-cancel" onClick={onCancelar} className="min-h-[44px] rounded-lg border-2 border-[#262626] bg-white px-4 text-sm font-semibold text-[#262626]">
            {t('adminPresenceTime.dialog.cancel')}
          </button>
          <button
            type="button"
            data-testid="adjustment-submit"
            disabled={problema !== null || enviando}
            onClick={() => void enviar()}
            className="min-h-[44px] rounded-lg bg-[#262626] px-4 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:opacity-60"
          >
            {t('adminPresenceTime.dialog.submit')}
          </button>
        </div>
      </div>
    </div>
  );
}
