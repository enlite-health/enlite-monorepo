import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@presentation/components/atoms/Button';
import { Heading } from '@presentation/components/atoms/Heading';
import { Text } from '@presentation/components/atoms/Text';
import { Combobox } from '@presentation/components/atoms/Combobox';
import { FormField } from '@presentation/components/molecules/FormField';
import { useServiceExitReasonOptions } from '@hooks/admin/useServiceExitReasonOptions';
import type { ShiftChangeQueueItem } from '@infrastructure/http/AdminShiftChangeRequestsApiService';

interface Props {
  item: ShiftChangeQueueItem;
  busy: boolean;
  errorKey: string | null;
  onConfirm: (reasonCode: string) => void;
  onCancel: () => void;
}

/** "Sacarla del turno": the reason comes from the exit catalog. Who covers the day is chosen on the itinerary screen, not here. */
export function ReleaseShiftDialog({ item, busy, errorKey, onConfirm, onCancel }: Props): JSX.Element {
  const { t: translate } = useTranslation();
  const t = (key: string, vars?: Record<string, unknown>): string => translate(`admin.shiftChangeRequests.${key}`, vars);
  const [reasonCode, setReasonCode] = useState('');
  const { options, status } = useServiceExitReasonOptions();
  const titleId = useId();
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => panelRef.current?.focus(), []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape' && !busy) onCancel();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [busy, onCancel]);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <div
        ref={panelRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        data-testid="shift-change-release-dialog"
        className="w-full max-w-lg space-y-3 rounded-card bg-white p-5 shadow-large focus:outline-none"
      >
        <Heading level={3} as="h2" id={titleId}>{t('dialog.title')}</Heading>
        <Text size="sm" color="primary" data-clarity-mask="True">{t('dialog.uncovered', { date: item.onDate.split('-').reverse().join('/') })}</Text>
        {item.kind === 'TIME' && <Text size="sm" weight="semibold" color="primary">{t('dialog.timeWarning')}</Text>}
        <FormField label={t('dialog.reason')} labelSize="compact" htmlFor="shift-change-reason">
          <Combobox
            inputSize="compact"
            valueClassName="text-primary"
            placeholderClassName="text-primary/70"
            id="shift-change-reason"
            data-testid="shift-change-reason"
            options={options.map((o) => ({ value: o.code, label: o.label }))}
            value={reasonCode}
            onChange={setReasonCode}
            placeholder={t('dialog.reasonPlaceholder')}
          />
        </FormField>
        {status === 'error' && <Text role="alert" data-testid="shift-change-reason-error" size="sm" weight="medium" color="inherit" className="text-red-900">{t('dialog.reasonLoadError')}</Text>}
        {errorKey && <Text role="alert" data-testid="shift-change-dialog-error" size="sm" weight="medium" color="inherit" className="text-red-900">{t(errorKey)}</Text>}
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button variant="outline" size="dense" disabled={busy} onClick={onCancel}>{t('dialog.cancel')}</Button>
          <Button variant="primary" size="dense" data-testid="shift-change-release-confirm" disabled={!reasonCode || busy} onClick={() => onConfirm(reasonCode)}>
            {t('dialog.confirm')}
          </Button>
        </div>
      </div>
    </div>
  );
}
