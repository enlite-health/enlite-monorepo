import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ADJUSTMENT_REASONS, AdminPresenceReviewApiService, type AdjustmentReason } from '@infrastructure/http/AdminPresenceReviewApiService';
import { Button } from '@presentation/components/atoms/Button';
import { Combobox } from '@presentation/components/atoms/Combobox';
import { Heading } from '@presentation/components/atoms/Heading';
import { Input } from '@presentation/components/atoms/Input';
import { Text } from '@presentation/components/atoms/Text';
import { Textarea } from '@presentation/components/atoms/Textarea';
import { FormField } from '@presentation/components/molecules/FormField';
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

  const id = (k: string): string => `${titleId}-${k}`;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-black/50 p-4">
      <div role="dialog" aria-modal="true" aria-labelledby={titleId} data-testid="adjustment-dialog" className="max-h-full w-full max-w-lg overflow-y-auto rounded-card bg-white p-5 shadow-large">
        <Heading level={3} as="h2" id={titleId}>{t('adminPresenceTime.dialog.title')}</Heading>
        <Text size="sm" color="tertiary" className="mt-1">{t('adminPresenceTime.dialog.help')}</Text>
        <div className="mt-3 space-y-3">
          <FormField label={t('adminPresenceTime.dialog.occurrence')} labelSize="compact" htmlFor={id('occurrence')}>
            <Input ref={firstRef} id={id('occurrence')} inputSize="dense" data-testid="adjustment-occurrence" value={form.occurrenceId} onChange={(e) => set('occurrenceId', e.target.value)} />
          </FormField>
          <FormField label={t('adminPresenceTime.dialog.slot')} labelSize="compact" htmlFor={id('slot')}>
            <Input id={id('slot')} inputSize="dense" data-testid="adjustment-slot" value={form.slotId} onChange={(e) => set('slotId', e.target.value)} />
          </FormField>
          <FormField label={t('adminPresenceTime.dialog.worker')} labelSize="compact" htmlFor={id('worker')}>
            <Input id={id('worker')} inputSize="dense" data-testid="adjustment-worker" value={form.workerId} onChange={(e) => set('workerId', e.target.value)} />
          </FormField>
          <FormField label={t('adminPresenceTime.dialog.country')} labelSize="compact">
            <Combobox
              inputSize="dense"
              valueClassName="text-primary"
              data-testid="adjustment-country"
              aria-label={t('adminPresenceTime.dialog.country')}
              options={countries.map((c) => ({ value: c, label: c }))}
              value={form.country}
              onChange={(v) => set('country', v)}
            />
          </FormField>
          <FormField label={t('adminPresenceTime.dialog.onDate')} labelSize="compact" htmlFor={id('date')}>
            <Input id={id('date')} type="date" inputSize="dense" data-testid="adjustment-date" value={form.onDate} onChange={(e) => set('onDate', e.target.value)} />
          </FormField>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <FormField label={t('adminPresenceTime.dialog.from')} labelSize="compact" htmlFor={id('from')}>
              <Input id={id('from')} type="datetime-local" inputSize="dense" data-testid="adjustment-from" value={form.from} onChange={(e) => set('from', e.target.value)} />
            </FormField>
            <FormField label={t('adminPresenceTime.dialog.to')} labelSize="compact" htmlFor={id('to')}>
              <Input id={id('to')} type="datetime-local" inputSize="dense" data-testid="adjustment-to" value={form.to} onChange={(e) => set('to', e.target.value)} />
            </FormField>
          </div>
          <FormField label={t('adminPresenceTime.dialog.reason')} labelSize="compact">
            <Combobox
              inputSize="dense"
              valueClassName="text-primary"
              data-testid="adjustment-reason"
              aria-label={t('adminPresenceTime.dialog.reason')}
              options={ADJUSTMENT_REASONS.map((r) => ({ value: r, label: t(`adminPresenceTime.reasons.${r}`) }))}
              value={form.reason}
              onChange={(v) => set('reason', v as AdjustmentReason)}
            />
          </FormField>
          {form.reason === 'OTHER' && (
            <FormField label={t('adminPresenceTime.dialog.note')} labelSize="compact" htmlFor={id('note')}>
              <Textarea
                id={id('note')}
                data-testid="adjustment-note"
                inputSize="dense"
                rows={3}
                maxLength={NOTE_MAX}
                value={form.note}
                onChange={(e) => set('note', e.target.value)}
              />
              <Text as="span" size="xs" color="tertiary" data-testid="adjustment-note-counter">{form.note.length}/{NOTE_MAX}</Text>
              <Text size="xs" weight="medium" color="inherit" className="text-red-900" data-testid="adjustment-health-warning">{t('adminPresenceTime.dialog.healthWarning')}</Text>
            </FormField>
          )}
        </div>
        {problema && <Text size="xs" color="tertiary" className="mt-2" data-testid="adjustment-hint">{t(`adminPresenceTime.validation.${problema}`)}</Text>}
        {erroKey && <Text role="alert" data-testid="adjustment-error" size="sm" weight="medium" color="inherit" className="mt-2 text-red-900">{t(erroKey)}</Text>}
        <div className="mt-4 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button variant="outline" size="dense" data-testid="adjustment-cancel" onClick={onCancelar}>
            {t('adminPresenceTime.dialog.cancel')}
          </Button>
          <Button variant="primary" size="dense" data-testid="adjustment-submit" disabled={problema !== null || enviando} onClick={() => void enviar()}>
            {t('adminPresenceTime.dialog.submit')}
          </Button>
        </div>
      </div>
    </div>
  );
}
