/**
 * PeriodClosePanel — fechar e reabrir o período da folha (spec 126 F8, T806). Cada botão atrás da sua célula (`payroll_period:close` fecha;
 * `payroll_period:reopen` pede e aprova a reabertura); célula ausente = botão ausente, sem célula nenhuma o painel nem existe. O painel NÃO age sobre o
 * medido: só fecha/reabre o mês. As pendências vêm do servidor (409 `PERIOD_HAS_PENDING`, só ids e contagens): enquanto houver alguma, o fechar fica
 * desabilitado — mas a TRAVA de verdade é do banco, que recusa de novo se sobrar pendência. A reabertura é em duas etapas: quem acabou de pedir não aprova
 * (e o servidor recusa o mesmo uid com 409 `REOPEN_SAME_ACTOR`).
 */
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@presentation/components/atoms/Button';
import { Combobox } from '@presentation/components/atoms/Combobox';
import { Heading } from '@presentation/components/atoms/Heading';
import { Input } from '@presentation/components/atoms/Input';
import { Text } from '@presentation/components/atoms/Text';
import { FormField } from '@presentation/components/molecules/FormField';
import { Card } from '@presentation/components/organisms/Card';
import { useHasCell } from '@presentation/hooks/useCellAccess';
import {
  AdminPresenceReviewApiService,
  PERIOD_PENDING_KINDS,
  PeriodPendingError,
  type PeriodReceipt,
} from '@infrastructure/http/AdminPresenceReviewApiService';
import { periodErrorKey } from './presenceReviewErrors';

type Pending = Pick<PeriodPendingError, 'counts' | 'ids'>;
type Done = { kind: 'closed'; lines: number } | { kind: 'waiting' } | { kind: 'reopened' };

export function PeriodClosePanel({ countries }: { countries: string[] }): JSX.Element | null {
  const { t } = useTranslation();
  const canClose = useHasCell('payroll_period', 'close');
  const canReopen = useHasCell('payroll_period', 'reopen');
  const [month, setMonth] = useState('');
  const [pickedCountry, setPickedCountry] = useState('');
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<Pending | null>(null);
  const [done, setDone] = useState<Done | null>(null);
  const [errorKey, setErrorKey] = useState<string | null>(null);
  const [requestedKey, setRequestedKey] = useState<string | null>(null);

  if (!canClose && !canReopen) return null;

  const country = pickedCountry || countries[0] || '';
  const period = month ? `${month}-01` : '';
  const total = pending ? Object.values(pending.counts).reduce((a, n) => a + (n ?? 0), 0) : 0;
  const ownRequest = requestedKey === `${country}|${period}`; // quem acabou de pedir não aprova
  const ready = !busy && country !== '' && period !== '';

  const limpar = (): void => { setPending(null); setDone(null); setErrorKey(null); };

  const run = async (call: () => Promise<PeriodReceipt>, onOk: (r: PeriodReceipt) => void): Promise<void> => {
    limpar();
    setBusy(true);
    try {
      onOk(await call());
    } catch (err) {
      if (err instanceof PeriodPendingError) setPending({ counts: err.counts, ids: err.ids });
      else setErrorKey(periodErrorKey(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section data-testid="period-panel">
      <Card rounded="lg" className="space-y-3 border border-gray-600 p-4 shadow-sm">
        <div>
          <Heading level={3} as="h2">{t('adminPresenceTime.period.title')}</Heading>
          <Text size="sm" color="tertiary">{t('adminPresenceTime.period.subtitle')}</Text>
        </div>

        <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
          <FormField label={t('adminPresenceTime.period.month')} labelSize="compact" htmlFor="period-month" className="sm:w-48">
            <Input
              id="period-month"
              data-testid="period-month"
              type="month"
              inputSize="dense"
              value={month}
              onChange={(e) => { setMonth(e.target.value); limpar(); }}
            />
          </FormField>
          {countries.length > 1 && (
            <FormField label={t('adminPresenceTime.period.country')} labelSize="compact" htmlFor="period-country">
              <Combobox
                inputSize="dense"
                valueClassName="text-primary"
                id="period-country"
                data-testid="period-country"
                options={countries.map((c) => ({ value: c, label: c }))}
                value={country}
                onChange={(v) => { setPickedCountry(v); limpar(); }}
              />
            </FormField>
          )}
          {canClose && (
            <Button variant="primary" size="dense" data-testid="period-close" disabled={!ready || total > 0} onClick={() => void run(() => AdminPresenceReviewApiService.closePeriod(country, period), (r) => setDone({ kind: 'closed', lines: r.lines ?? 0 }))}>
              {busy ? t('adminPresenceTime.period.closing') : t('adminPresenceTime.period.close')}
            </Button>
          )}
        </div>

        {pending && (
          <div data-testid="period-pending" role="alert" className="space-y-2 rounded-input border border-red-900 p-3">
            <Text size="sm" weight="semibold" color="inherit" className="text-red-900">{t('adminPresenceTime.period.pendingTitle')}</Text>
            <Text size="sm" color="tertiary">{t('adminPresenceTime.period.pendingHint')}</Text>
            <ul className="space-y-2">
              {PERIOD_PENDING_KINDS.filter((k) => (pending.counts[k] ?? 0) > 0).map((k) => (
                <li key={k} data-testid={`period-pending-${k}`}>
                  <Text as="span" size="sm" weight="semibold" color="primary">{t(`adminPresenceTime.period.kinds.${k}`)}</Text>{' '}
                  <Text as="span" size="sm" color="primary" data-testid="period-pending-count">{t('adminPresenceTime.period.pendingCount', { count: pending.counts[k] })}</Text>
                  <Text as="span" size="xs" color="tertiary" className="mt-1 block break-all">{(pending.ids[k] ?? []).join(' · ')}</Text>
                </li>
              ))}
            </ul>
            <Button variant="primary" size="dense" data-testid="period-pending-retry" onClick={() => setPending(null)}>{t('adminPresenceTime.period.retry')}</Button>
          </div>
        )}

        {canReopen && (
          <div className="space-y-2 border-t border-gray-600 pt-3">
            <Text size="sm" weight="semibold" color="primary">{t('adminPresenceTime.period.reopenTitle')}</Text>
            <Text size="sm" color="tertiary">{t('adminPresenceTime.period.reopenHint')}</Text>
            <div className="flex flex-wrap gap-2">
              <Button variant="primary" size="dense" data-testid="period-reopen-request" disabled={!ready} onClick={() => void run(() => AdminPresenceReviewApiService.requestPeriodReopen(country, period), () => { setRequestedKey(`${country}|${period}`); setDone({ kind: 'waiting' }); })}>
                {t('adminPresenceTime.period.reopenRequest')}
              </Button>
              <Button variant="primary" size="dense" data-testid="period-reopen-approve" disabled={!ready || ownRequest} onClick={() => void run(() => AdminPresenceReviewApiService.approvePeriodReopen(country, period), () => setDone({ kind: 'reopened' }))}>
                {t('adminPresenceTime.period.reopenApprove')}
              </Button>
            </div>
            {ownRequest && <Text size="sm" color="tertiary">{t('adminPresenceTime.period.reopenOwnApproval')}</Text>}
          </div>
        )}

        {done?.kind === 'closed' && <Text role="status" data-testid="period-closed" size="sm" weight="medium" color="primary">{t('adminPresenceTime.period.closed', { lines: done.lines })}</Text>}
        {done?.kind === 'waiting' && <Text role="status" data-testid="period-reopen-waiting" size="sm" weight="medium" color="primary">{t('adminPresenceTime.period.reopenWaiting')}</Text>}
        {done?.kind === 'reopened' && <Text role="status" data-testid="period-reopened" size="sm" weight="medium" color="primary">{t('adminPresenceTime.period.reopened')}</Text>}
        {errorKey && <Text role="alert" data-testid="period-error" size="sm" weight="medium" color="inherit" className="text-red-900">{t(errorKey)}</Text>}
      </Card>
    </section>
  );
}
