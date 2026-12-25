/**
 * PeriodClosePanel — fechar e reabrir o período da folha (spec 126 F8, T806). Cada botão atrás da sua célula (`payroll_period:close` fecha;
 * `payroll_period:reopen` pede e aprova a reabertura); célula ausente = botão ausente, sem célula nenhuma o painel nem existe. O painel NÃO age sobre o
 * medido: só fecha/reabre o mês. As pendências vêm do servidor (409 `PERIOD_HAS_PENDING`, só ids e contagens): enquanto houver alguma, o fechar fica
 * desabilitado — mas a TRAVA de verdade é do banco, que recusa de novo se sobrar pendência. A reabertura é em duas etapas: quem acabou de pedir não aprova
 * (e o servidor recusa o mesmo uid com 409 `REOPEN_SAME_ACTOR`).
 * F10: o ESTADO do mês (fechado, linhas, reabertura pedida por quem) vem do servidor (`GET .../period/state`, célula `payroll_period:close`); a tela não o simula.
 * Pendência com tela própria vira link para a aba certa; a que não tem tela (turno aberto) fica como texto com a contagem.
 */
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Badge } from '@presentation/components/atoms/Badge';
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
  type PeriodPendingKind,
  type PeriodReceipt,
  type PeriodStateView,
} from '@infrastructure/http/AdminPresenceReviewApiService';
import { periodErrorKey } from './presenceReviewErrors';

type Done = { kind: 'closed'; lines: number } | { kind: 'waiting' } | { kind: 'reopened' };
/** Para onde cada espécie de pendência leva. Turno aberto não tem tela: fica sem link. */
export type PendingTarget = { tab: 'queue'; kind: 'EXCEPTION_PENDING' } | { tab: 'adjustments' };
const LINK: Partial<Record<PeriodPendingKind, PendingTarget>> = {
  PLACE_PENDING: { tab: 'queue', kind: 'EXCEPTION_PENDING' },
  ADJUSTMENT_UNDECIDED: { tab: 'adjustments' },
};
// Vermelho AAA sobre branco (red-900, #7F1D1D: 10,4:1).
const ERRO = 'text-red-900';
const p2 = (n: number): string => String(n).padStart(2, '0');
// Montado à mão: o ICU do Node/jsdom devolve "2/12" para `day: '2-digit'` em es-AR.
const ddmm = (iso: string): string => { const d = new Date(iso); return `${p2(d.getDate())}/${p2(d.getMonth() + 1)}`; };

interface Props {
  countries: string[];
  /** Link de uma pendência: a página troca de aba (e filtro) e o país passa junto. */
  onIrPendencia: (target: PendingTarget, country: string) => void;
}

export function PeriodClosePanel({ countries, onIrPendencia }: Props): JSX.Element | null {
  const { t } = useTranslation();
  const canClose = useHasCell('payroll_period', 'close');
  const canReopen = useHasCell('payroll_period', 'reopen');
  const [month, setMonth] = useState('');
  const [pickedCountry, setPickedCountry] = useState('');
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<Partial<Record<PeriodPendingKind, number>> | null>(null);
  const [done, setDone] = useState<Done | null>(null);
  const [errorKey, setErrorKey] = useState<string | null>(null);
  const [estado, setEstado] = useState<PeriodStateView | null>(null);
  const [estadoErro, setEstadoErro] = useState(false);
  const [relido, setRelido] = useState(0);

  const country = pickedCountry || countries[0] || '';
  const period = month ? `${month}-01` : '';

  // O estado é do servidor; relê depois de cada ação (read-back). Só quem fecha lê (a rota pede `payroll_period:close`).
  useEffect(() => {
    setEstado(null);
    setEstadoErro(false);
    if (!canClose || !country || !period) return;
    let vivo = true;
    AdminPresenceReviewApiService.getPeriodState(country, period)
      .then((e) => vivo && setEstado(e))
      .catch(() => vivo && setEstadoErro(true));
    return () => {
      vivo = false;
    };
  }, [canClose, country, period, relido]);

  if (!canClose && !canReopen) return null;

  const total = pending ? Object.values(pending).reduce((a, n) => a + (n ?? 0), 0) : 0;
  const ready = !busy && country !== '' && period !== '';
  const st = estado?.state;

  const limpar = (): void => { setPending(null); setDone(null); setErrorKey(null); };

  const run = async (call: () => Promise<PeriodReceipt>, onOk: (r: PeriodReceipt) => void): Promise<void> => {
    limpar();
    setBusy(true);
    try {
      onOk(await call());
    } catch (err) {
      if (err instanceof PeriodPendingError) setPending(err.counts);
      else setErrorKey(periodErrorKey(err));
    } finally {
      setBusy(false);
      setRelido((n) => n + 1);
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
            <Button
              variant="primary"
              size="dense"
              data-testid="period-close"
              disabled={!ready || total > 0 || (st !== undefined && st !== 'OPEN')}
              onClick={() => void run(() => AdminPresenceReviewApiService.closePeriod(country, period), (r) => setDone({ kind: 'closed', lines: r.lines ?? 0 }))}
            >
              {busy ? t('adminPresenceTime.period.closing') : t('adminPresenceTime.period.close')}
            </Button>
          )}
          {st && st !== 'OPEN' && (
            <span data-testid="period-closed-badge" className="sm:self-center">
              <Badge tone="success">
                {estado?.lineCount != null ? t('adminPresenceTime.period.closedBadge', { count: estado.lineCount }) : t('adminPresenceTime.period.closedBadgeNoCount')}
              </Badge>
            </span>
          )}
        </div>
        {estadoErro && <Text role="alert" data-testid="period-state-error" size="sm" weight="medium" color="inherit" className={ERRO}>{t('adminPresenceTime.period.stateError')}</Text>}

        {pending && (
          <div data-testid="period-pending" role="alert" className="space-y-2 rounded-input border border-red-900 p-3">
            <Text size="sm" weight="semibold" color="inherit" className={ERRO}>{t('adminPresenceTime.period.pendingTitle')}</Text>
            <ul className="flex flex-wrap gap-x-6 gap-y-2">
              {PERIOD_PENDING_KINDS.filter((k) => (pending[k] ?? 0) > 0).map((k) => {
                const label = t('adminPresenceTime.period.pendingItem', { label: t(`adminPresenceTime.period.pendingKinds.${k}`), count: pending[k] });
                const alvo = LINK[k];
                return (
                  <li key={k} data-testid={`period-pending-${k}`}>
                    {alvo ? (
                      <Button variant="ghost" size="sm" data-testid="period-pending-link" className="underline" onClick={() => onIrPendencia(alvo, country)}>
                        {label} →
                      </Button>
                    ) : (
                      <Text as="span" size="sm" color="primary" data-testid="period-pending-count" className="inline-block py-1">{label}</Text>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        )}

        {canReopen && st !== 'OPEN' && (
          <div className="space-y-2 border-t border-gray-600 pt-3">
            <Text size="sm" weight="semibold" color="primary">{t('adminPresenceTime.period.reopenTitle')}</Text>
            <Text size="sm" color="tertiary">{t('adminPresenceTime.period.reopenHint')}</Text>
            {st === 'REOPENING' && estado && (
              <Text size="sm" weight="semibold" color="primary" data-testid="period-reopen-requested">
                {[
                  estado.closedAt ? t('adminPresenceTime.period.closedOn', { date: ddmm(estado.closedAt) }) : null,
                  t('adminPresenceTime.period.reopenPending', {
                    name: estado.isRequester ? t('adminPresenceTime.launchedBy.self') : estado.reopenRequestedByName ?? t('adminPresenceTime.period.someone'),
                    date: estado.reopenRequestedAt ? ddmm(estado.reopenRequestedAt) : '—',
                  }),
                ].filter(Boolean).join(' · ')}
              </Text>
            )}
            <div className="flex flex-wrap gap-2">
              {st !== 'REOPENING' && (
                <Button variant="outline" size="dense" data-testid="period-reopen-request" disabled={!ready} onClick={() => void run(() => AdminPresenceReviewApiService.requestPeriodReopen(country, period), () => setDone({ kind: 'waiting' }))}>
                  {t('adminPresenceTime.period.reopenRequest')}
                </Button>
              )}
              {st !== 'CLOSED' && (
                <Button variant="primary" size="dense" data-testid="period-reopen-approve" disabled={!ready || estado?.isRequester === true} onClick={() => void run(() => AdminPresenceReviewApiService.approvePeriodReopen(country, period), () => setDone({ kind: 'reopened' }))}>
                  {t('adminPresenceTime.period.reopenApprove')}
                </Button>
              )}
            </div>
            {estado?.isRequester && <Text size="sm" color="primary" data-testid="period-reopen-own">{t('adminPresenceTime.period.reopenOwnApproval')}</Text>}
          </div>
        )}

        {done?.kind === 'closed' && <Text role="status" data-testid="period-closed" size="sm" weight="medium" color="primary">{t('adminPresenceTime.period.closed', { lines: done.lines })}</Text>}
        {done?.kind === 'waiting' && <Text role="status" data-testid="period-reopen-waiting" size="sm" weight="medium" color="primary">{t('adminPresenceTime.period.reopenWaiting')}</Text>}
        {done?.kind === 'reopened' && <Text role="status" data-testid="period-reopened" size="sm" weight="medium" color="primary">{t('adminPresenceTime.period.reopened')}</Text>}
        {errorKey && <Text role="alert" data-testid="period-error" size="sm" weight="medium" color="inherit" className={ERRO}>{t(errorKey)}</Text>}
      </Card>
    </section>
  );
}
