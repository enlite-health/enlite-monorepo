import { useEffect, useId, useState, type JSX } from 'react';
import { useTranslation } from 'react-i18next';
import { AdminPresenceReviewApiService, type WorkerShiftOption } from '@infrastructure/http/AdminPresenceReviewApiService';
import { formatCaseNumber } from '@domain/value-objects/caseNumberFormat';
import { Combobox } from '@presentation/components/atoms/Combobox';
import { Input } from '@presentation/components/atoms/Input';
import { Text } from '@presentation/components/atoms/Text';
import { FormField } from '@presentation/components/molecules/FormField';
import { DASH } from './presenceReviewHelpers';
import { useWorkerSearch, type WorkerOption } from './useWorkerSearch';

export interface ShiftPick {
  workerId: string;
  onDate: string;
  occurrenceId: string;
  slotId: string;
}

interface Props {
  country: string;
  value: ShiftPick;
  /** Estável (useCallback): entra nas dependências do efeito que relê os turnos. */
  onChange: (patch: Partial<ShiftPick>) => void;
}

/**
 * "Ajuste sin fila" sem digitar uuid (spec 126 F10): prestadora (busca por nome) → fecha → turno daquele dia. Os ids saem do servidor
 * (`occurrenceId` é derivado SÓ lá); a tela não calcula nada. O rótulo do turno leva o nº do caso (pseudônimo), nunca nome de paciente.
 */
export function WorkerShiftFields({ country, value, onChange }: Props): JSX.Element {
  const { t } = useTranslation();
  const uid = useId();
  const { options, status, term, search } = useWorkerSearch();
  const [chosen, setChosen] = useState<WorkerOption | null>(null);
  const [shifts, setShifts] = useState<WorkerShiftOption[] | null>(null);
  const [shiftsError, setShiftsError] = useState(false);
  const { workerId, onDate } = value;

  useEffect(() => {
    onChange({ occurrenceId: '', slotId: '' });
    setShifts(null);
    setShiftsError(false);
    if (!workerId || !onDate || !country) return;
    let vivo = true;
    AdminPresenceReviewApiService.getWorkerShifts({ workerId, date: onDate, country })
      .then((list) => vivo && setShifts(list))
      .catch(() => vivo && setShiftsError(true));
    return () => {
      vivo = false;
    };
  }, [workerId, onDate, country, onChange]);

  const workerOptions = chosen && !options.some((o) => o.id === chosen.id) ? [chosen, ...options] : options;
  const empty = status === 'error' ? t('adminPresenceTime.dialog.workerSearchError') : status === 'loading' ? t('adminPresenceTime.dialog.workerSearching') : term === '' ? t('adminPresenceTime.dialog.workerTypeName') : t('adminPresenceTime.dialog.workerNoResults');
  const caseLabel = (n: number | null): string => (formatCaseNumber(n) ? t('admin.presenceReview.caseLabel', { number: formatCaseNumber(n) }) : DASH);

  return (
    <>
      <FormField label={t('adminPresenceTime.dialog.workerSearch')} labelSize="compact">
        <Combobox
          inputSize="dense"
          valueClassName="text-primary"
          data-testid="adjustment-worker"
          aria-label={t('adminPresenceTime.dialog.workerSearch')}
          placeholder={t('adminPresenceTime.dialog.workerPlaceholder')}
          searchPlaceholder={t('adminPresenceTime.dialog.workerSearchPlaceholder')}
          options={workerOptions.map((o) => ({ value: o.id, label: o.name }))}
          value={workerId}
          onChange={(id) => { setChosen(workerOptions.find((o) => o.id === id) ?? null); onChange({ workerId: id }); }}
          onSearchChange={search}
          serverSearchTerm={term}
          emptyMessage={empty}
          noResultsLabel={empty}
        />
      </FormField>
      <FormField label={t('adminPresenceTime.dialog.onDate')} labelSize="compact" htmlFor={`${uid}-date`}>
        <Input id={`${uid}-date`} type="date" inputSize="dense" data-testid="adjustment-date" value={onDate} onChange={(e) => onChange({ onDate: e.target.value })} />
      </FormField>
      <FormField label={t('adminPresenceTime.dialog.shiftPick')} labelSize="compact">
        <Combobox
          inputSize="dense"
          valueClassName="text-primary"
          data-testid="adjustment-shift"
          aria-label={t('adminPresenceTime.dialog.shiftPick')}
          placeholder={t('adminPresenceTime.dialog.shiftPlaceholder')}
          disabled={!shifts || shifts.length === 0}
          options={(shifts ?? []).map((s) => ({ value: s.occurrenceId, label: t('adminPresenceTime.dialog.shiftOption', { caseLabel: caseLabel(s.caseNumber), start: s.start, end: s.end }) }))}
          value={value.occurrenceId}
          onChange={(id) => { const s = shifts?.find((x) => x.occurrenceId === id); if (s) onChange({ occurrenceId: s.occurrenceId, slotId: s.slotId }); }}
        />
      </FormField>
      {shifts?.length === 0 && <Text size="xs" color="tertiary" data-testid="adjustment-no-shifts">{t('adminPresenceTime.dialog.noShifts')}</Text>}
      {shiftsError && <Text role="alert" size="xs" weight="medium" color="inherit" className="text-red-900" data-testid="adjustment-shifts-error">{t('adminPresenceTime.dialog.shiftsError')}</Text>}
    </>
  );
}
