import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ADJUSTMENT_REASONS,
  AdminPresenceReviewApiService,
  type AdjustmentReason,
  type PresenceReviewItem,
  type TimeMirror,
} from '@infrastructure/http/AdminPresenceReviewApiService';
import { formatCaseNumber } from '@domain/value-objects/caseNumberFormat';
import { useHasCell } from '@presentation/hooks/useCellAccess';
import { Button } from '@presentation/components/atoms/Button';
import { Combobox } from '@presentation/components/atoms/Combobox';
import { Heading } from '@presentation/components/atoms/Heading';
import { Input } from '@presentation/components/atoms/Input';
import { Text } from '@presentation/components/atoms/Text';
import { Textarea } from '@presentation/components/atoms/Textarea';
import { FormField } from '@presentation/components/molecules/FormField';
import { Card } from '@presentation/components/organisms/Card';
import { shiftLabel } from './presenceReviewHelpers';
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

const DIA_MS = 86_400_000;
const hhmm = (iso: string): string => { const d = new Date(iso); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
const nextDay = (day: string): string => new Date(Date.parse(`${day}T00:00:00Z`) + DIA_MS).toISOString().slice(0, 10);

/** Trecho do turno da linha em `datetime-local`: fim <= início vira o dia seguinte (turno que vira a meia-noite). */
function rangeOf(onDate: string, from: string, to: string): { from: string; to: string } {
  return { from: from ? `${onDate}T${from}` : '', to: to ? `${to <= from ? nextDay(onDate) : onDate}T${to}` : '' };
}

/** Espelho resumido por tipo de trecho ("—" se não há). Só leitura. */
function mirrorSummary(m: TimeMirror, type: TimeMirror['lines'][number]['type']): string {
  const lines = m.lines.filter((l) => l.type === type);
  return lines.length === 0 ? '—' : lines.map((l) => `${hhmm(l.from)}–${l.to ? hhmm(l.to) : '…'}`).join(', ');
}

interface Props {
  /** Países do escopo do ator (contrato de autorização). */
  countries: readonly string[];
  /** Ajuste nascido da LINHA da fila (spec 126 F10): ids, dia e país vêm do item; a tela só pede Desde, Hasta, Motivo e Nota. Sem item = "Ajuste sin fila". */
  item?: PresenceReviewItem;
  /** País da página da fila (o item é dele). */
  itemCountry?: string;
  onLancado: () => void;
  onCancelar: () => void;
}

/**
 * "Lançar ajuste" (spec 126 §7.4): a coordenação corrige a hora de uma ocorrência. Só abre para quem tem `presence_time:request` (a página decide).
 * Nasce PENDENTE: outra pessoa aprova. O uid do solicitante é o do token, nunca vai no corpo. O texto livre só existe com `OTHER` e leva aviso de saúde.
 * `adjustmentId` é gerado UMA vez por abertura: reenviar o mesmo envio não duplica.
 */
export function AdjustmentDialog({ countries, item, itemCountry, onLancado, onCancelar }: Props): JSX.Element {
  const { t } = useTranslation();
  const titleId = useId();
  const firstRef = useRef<HTMLInputElement>(null);
  const adjustmentId = useRef(crypto.randomUUID());
  const canMirror = useHasCell('presence_time', 'decide');
  const [horas, setHoras] = useState({ from: item?.startTime ?? '', to: item?.endTime ?? '' });
  const [mirror, setMirror] = useState<TimeMirror | null>(null);
  const [form, setForm] = useState<AdjustmentForm>(() =>
    item && item.slotId && item.onDate
      ? {
        occurrenceId: item.occurrenceId, slotId: item.slotId, workerId: item.workerId, country: itemCountry ?? countries[0] ?? '', onDate: item.onDate,
        ...rangeOf(item.onDate, item.startTime ?? '', item.endTime ?? ''), reason: 'FORGOT_CHECK_IN', note: '',
      }
      : { occurrenceId: '', slotId: '', workerId: '', country: countries[0] ?? '', onDate: '', from: '', to: '', reason: 'FORGOT_CHECK_IN', note: '' });
  const [enviando, setEnviando] = useState(false);
  const [erroKey, setErroKey] = useState<string | null>(null);
  const set = <K extends keyof AdjustmentForm>(k: K, v: AdjustmentForm[K]) => setForm((p) => ({ ...p, [k]: v }));
  const problema = validateAdjustment(form);
  // Na linha o texto é opcional para todo motivo (o attendance só exige com OTHER); no "sin fila" segue só com OTHER.
  const comNota = item !== undefined || form.reason === 'OTHER';

  const setHora = (k: 'from' | 'to', v: string): void => {
    const next = { ...horas, [k]: v };
    setHoras(next);
    if (form.onDate) setForm((p) => ({ ...p, ...rangeOf(p.onDate, next.from, next.to) }));
  };

  useEffect(() => {
    if (!item || !canMirror) return;
    let vivo = true;
    AdminPresenceReviewApiService.getTimeMirror(item.occurrenceId).then((m) => vivo && setMirror(m)).catch(() => undefined); // sem espelho: o resumo some, o ajuste segue
    return () => {
      vivo = false;
    };
  }, [item, canMirror]);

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
        note: comNota && form.note.trim() !== '' ? form.note.trim() : null,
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
        <Heading level={3} as="h2" id={titleId}>{t(item ? 'adminPresenceTime.dialog.rowTitle' : 'adminPresenceTime.dialog.title')}</Heading>
        {item ? (
          <div data-testid="adjustment-row-context" className="mt-3">
          <Card rounded="md" backgroundColor="bg-gray-200" className="space-y-1 p-3">
            <Text size="sm" weight="semibold" color="primary">{t('adminPresenceTime.dialog.shift', { shift: shiftLabel(item) })}</Text>
            <Text size="sm" color="primary">
              {t('adminPresenceTime.dialog.workerCase', {
                worker: item.workerName ?? '—',
                caseLabel: formatCaseNumber(item.caseNumber) ? t('admin.presenceReview.caseLabel', { number: formatCaseNumber(item.caseNumber) }) : '—',
              })}
            </Text>
            {mirror && (
              <Text size="sm" color="primary" data-testid="adjustment-row-mirror">
                <Text as="span" size="sm" weight="semibold" color="primary">{t('adminPresenceTime.dialog.mirror')}</Text>
                {' · '}
                {t('adminPresenceTime.dialog.mirrorSummary', { measured: mirrorSummary(mirror, 'MEASURED'), extension: mirrorSummary(mirror, 'EXTENSION'), adjustment: mirrorSummary(mirror, 'ADJUSTMENT') })}
              </Text>
            )}
          </Card>
          </div>
        ) : (
          <Text size="sm" color="tertiary" className="mt-1">{t('adminPresenceTime.dialog.help')}</Text>
        )}
        <div className="mt-3 space-y-3">
          {!item && (<>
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
          </>)}
          {item ? (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <FormField label={t('adminPresenceTime.dialog.from')} labelSize="compact" htmlFor={id('from')}>
                <Input ref={firstRef} id={id('from')} type="time" inputSize="dense" data-testid="adjustment-from" value={horas.from} onChange={(e) => setHora('from', e.target.value)} />
              </FormField>
              <FormField label={t('adminPresenceTime.dialog.to')} labelSize="compact" htmlFor={id('to')}>
                <Input id={id('to')} type="time" inputSize="dense" data-testid="adjustment-to" value={horas.to} onChange={(e) => setHora('to', e.target.value)} />
              </FormField>
            </div>
          ) : (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <FormField label={t('adminPresenceTime.dialog.from')} labelSize="compact" htmlFor={id('from')}>
              <Input id={id('from')} type="datetime-local" inputSize="dense" data-testid="adjustment-from" value={form.from} onChange={(e) => set('from', e.target.value)} />
            </FormField>
            <FormField label={t('adminPresenceTime.dialog.to')} labelSize="compact" htmlFor={id('to')}>
              <Input id={id('to')} type="datetime-local" inputSize="dense" data-testid="adjustment-to" value={form.to} onChange={(e) => set('to', e.target.value)} />
            </FormField>
          </div>
          )}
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
          {comNota && (
            <FormField label={t(item ? 'adminPresenceTime.dialog.noteLabel' : 'adminPresenceTime.dialog.note')} labelSize="compact" htmlFor={id('note')}>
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
        {item && <Text size="sm" color="primary" className="mt-3" data-testid="adjustment-pending-notice">{t('adminPresenceTime.dialog.pendingNotice')}</Text>}
        {problema && <Text size="xs" color="tertiary" className="mt-2" data-testid="adjustment-hint">{t(`adminPresenceTime.validation.${problema}`)}</Text>}
        {erroKey && <Text role="alert" data-testid="adjustment-error" size="sm" weight="medium" color="inherit" className="mt-2 text-red-900">{t(erroKey)}</Text>}
        <div className="mt-4 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button variant="outline" size="dense" data-testid="adjustment-cancel" onClick={onCancelar}>
            {t('adminPresenceTime.dialog.cancel')}
          </Button>
          <Button variant="primary" size="dense" data-testid="adjustment-submit" disabled={problema !== null || enviando} onClick={() => void enviar()}>
            {t(item ? 'adminPresenceTime.dialog.submitRow' : 'adminPresenceTime.dialog.submit')}
          </Button>
        </div>
      </div>
    </div>
  );
}
