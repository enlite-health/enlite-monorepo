/**
 * PeriodClosePanel — fechar e reabrir o período da folha (spec 126 F8, T806). Cada botão atrás da sua célula (`payroll_period:close` fecha;
 * `payroll_period:reopen` pede e aprova a reabertura); célula ausente = botão ausente, sem célula nenhuma o painel nem existe. O painel NÃO age sobre o
 * medido: só fecha/reabre o mês. As pendências vêm do servidor (409 `PERIOD_HAS_PENDING`, só ids e contagens): enquanto houver alguma, o fechar fica
 * desabilitado — mas a TRAVA de verdade é do banco, que recusa de novo se sobrar pendência. A reabertura é em duas etapas: quem acabou de pedir não aprova
 * (e o servidor recusa o mesmo uid com 409 `REOPEN_SAME_ACTOR`).
 */
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Combobox } from '@presentation/components/atoms/Combobox';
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

const BTN = 'min-h-[44px] rounded-lg bg-[#262626] px-4 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50';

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
    <section data-testid="period-panel" className="space-y-3 rounded-lg border-2 border-[#262626] bg-white p-4">
      <div>
        <h2 className="text-lg font-semibold text-[#1A1A1A]">{t('adminPresenceTime.period.title')}</h2>
        <p className="text-sm text-[#404040]">{t('adminPresenceTime.period.subtitle')}</p>
      </div>

      <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
        <div className="flex flex-col gap-1 text-sm font-medium text-[#262626]">
          <label htmlFor="period-month">{t('adminPresenceTime.period.month')}</label>
          <input
            id="period-month"
            data-testid="period-month"
            type="month"
            value={month}
            onChange={(e) => { setMonth(e.target.value); limpar(); }}
            className="min-h-[44px] rounded-lg border-2 border-[#262626] px-3 text-[#1A1A1A]"
          />
        </div>
        {countries.length > 1 && (
          <div className="flex flex-col gap-1 text-sm font-medium text-[#262626]">
            <label htmlFor="period-country">{t('adminPresenceTime.period.country')}</label>
            <Combobox
              id="period-country"
              data-testid="period-country"
              options={countries.map((c) => ({ value: c, label: c }))}
              value={country}
              onChange={(v) => { setPickedCountry(v); limpar(); }}
            />
          </div>
        )}
        {canClose && (
          <button type="button" data-testid="period-close" disabled={!ready || total > 0} onClick={() => void run(() => AdminPresenceReviewApiService.closePeriod(country, period), (r) => setDone({ kind: 'closed', lines: r.lines ?? 0 }))} className={BTN}>
            {busy ? t('adminPresenceTime.period.closing') : t('adminPresenceTime.period.close')}
          </button>
        )}
      </div>

      {pending && (
        <div data-testid="period-pending" role="alert" className="space-y-2 rounded-lg border-2 border-[#7A0C0C] p-3">
          <p className="text-sm font-semibold text-[#7A0C0C]">{t('adminPresenceTime.period.pendingTitle')}</p>
          <p className="text-sm text-[#404040]">{t('adminPresenceTime.period.pendingHint')}</p>
          <ul className="space-y-2">
            {PERIOD_PENDING_KINDS.filter((k) => (pending.counts[k] ?? 0) > 0).map((k) => (
              <li key={k} data-testid={`period-pending-${k}`} className="text-sm text-[#262626]">
                <span className="font-semibold">{t(`adminPresenceTime.period.kinds.${k}`)}</span>{' '}
                <span data-testid="period-pending-count">{t('adminPresenceTime.period.pendingCount', { count: pending.counts[k] })}</span>
                <span className="mt-1 block break-all text-xs text-[#404040]">{(pending.ids[k] ?? []).join(' · ')}</span>
              </li>
            ))}
          </ul>
          <button type="button" data-testid="period-pending-retry" onClick={() => setPending(null)} className={BTN}>{t('adminPresenceTime.period.retry')}</button>
        </div>
      )}

      {canReopen && (
        <div className="space-y-2 border-t border-[#D4D4D4] pt-3">
          <p className="text-sm font-semibold text-[#262626]">{t('adminPresenceTime.period.reopenTitle')}</p>
          <p className="text-sm text-[#404040]">{t('adminPresenceTime.period.reopenHint')}</p>
          <div className="flex flex-wrap gap-2">
            <button type="button" data-testid="period-reopen-request" disabled={!ready} onClick={() => void run(() => AdminPresenceReviewApiService.requestPeriodReopen(country, period), () => { setRequestedKey(`${country}|${period}`); setDone({ kind: 'waiting' }); })} className={BTN}>
              {t('adminPresenceTime.period.reopenRequest')}
            </button>
            <button type="button" data-testid="period-reopen-approve" disabled={!ready || ownRequest} onClick={() => void run(() => AdminPresenceReviewApiService.approvePeriodReopen(country, period), () => setDone({ kind: 'reopened' }))} className={BTN}>
              {t('adminPresenceTime.period.reopenApprove')}
            </button>
          </div>
          {ownRequest && <p className="text-sm text-[#404040]">{t('adminPresenceTime.period.reopenOwnApproval')}</p>}
        </div>
      )}

      {done?.kind === 'closed' && <p role="status" data-testid="period-closed" className="text-sm font-medium text-[#1A1A1A]">{t('adminPresenceTime.period.closed', { lines: done.lines })}</p>}
      {done?.kind === 'waiting' && <p role="status" data-testid="period-reopen-waiting" className="text-sm font-medium text-[#1A1A1A]">{t('adminPresenceTime.period.reopenWaiting')}</p>}
      {done?.kind === 'reopened' && <p role="status" data-testid="period-reopened" className="text-sm font-medium text-[#1A1A1A]">{t('adminPresenceTime.period.reopened')}</p>}
      {errorKey && <p role="alert" data-testid="period-error" className="text-sm font-medium text-[#7A0C0C]">{t(errorKey)}</p>}
    </section>
  );
}
