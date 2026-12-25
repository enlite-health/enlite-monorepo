import { useTranslation } from 'react-i18next';
import { Text } from '@presentation/components/atoms/Text';
import { Button } from '@presentation/components/atoms/Button';

interface WorkerEditAlertsProps {
  /** Address error shown next to Guardar (the field itself is at the end of the scrolling body). */
  addressError?: string;
  /** Typed address without a chosen suggestion: the worker would stay blocked from applying. */
  showNoPointWarning: boolean;
  /** Pending registration tokens when saving would demote a REGISTERED worker; `null` = no confirmation. */
  demotePending: string[] | null;
  onConfirmDemote: () => void;
  onCancelDemote: () => void;
}

/** Band under the drawer header: errors and the demotion confirmation stay visible without scrolling. */
export function WorkerEditAlerts({
  addressError,
  showNoPointWarning,
  demotePending,
  onConfirmDemote,
  onCancelDemote,
}: WorkerEditAlertsProps): JSX.Element | null {
  const { t } = useTranslation();
  const tm = (k: string, def: string, opts?: Record<string, unknown>) =>
    t(`admin.workerDetail.editModal.${k}`, { defaultValue: def, ...opts });

  if (!addressError && !demotePending) return null;

  const fields = (demotePending ?? [])
    .map((f) => t(`admin.blockedAttempts.missingField.${f}`, { defaultValue: f }))
    .join(', ');

  return (
    <div className="px-8 py-3 border-b border-slate-100 shrink-0 flex flex-col gap-2">
      {addressError && (
        <div role="alert" data-testid="we-error-banner" className="bg-red-50 border border-red-200 rounded-lg px-4 py-2 flex flex-col gap-1">
          <Text size="sm" className="!text-red-700">{addressError}</Text>
          {showNoPointWarning && (
            <Text size="xs" className="!text-red-700">
              {tm('noPointWarning', 'Sin ubicar, la prestadora queda bloqueada para postularse')}
            </Text>
          )}
        </div>
      )}
      {demotePending && (
        <div role="alertdialog" data-testid="we-demote-confirm" className="bg-amber-50 border border-amber-200 rounded-lg px-4 py-3 flex flex-col gap-3">
          <Text size="sm" className="!text-amber-900">
            {tm('demoteWarning', 'Al guardar, pasa a «Registro incompleto» y pierde sus postulaciones. Falta: {{fields}}', { fields })}
          </Text>
          <div className="flex gap-3">
            <Button type="button" variant="primary" size="sm" onClick={onConfirmDemote} data-testid="we-demote-confirm-yes">
              {tm('demoteConfirm', 'Guardar igual')}
            </Button>
            <Button type="button" variant="outline" size="sm" onClick={onCancelDemote} data-testid="we-demote-confirm-no">
              {tm('demoteCancel', 'Cancelar')}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
