import { Fragment, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Badge } from '@presentation/components/atoms/Badge';
import { Button } from '@presentation/components/atoms/Button';
import { Combobox } from '@presentation/components/atoms/Combobox';
import { Text } from '@presentation/components/atoms/Text';
import { FormField } from '@presentation/components/molecules/FormField';
import { InlineLoadingState } from '@presentation/components/molecules/InlineLoadingState/InlineLoadingState';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@presentation/components/atoms/Table';
import { Card } from '@presentation/components/organisms/Card';
import {
  AdminPresenceReviewApiService,
  type AdjustmentDecision,
  type PendingAdjustment,
  type PendingAdjustmentsPage,
  type TimeMirror,
} from '@infrastructure/http/AdminPresenceReviewApiService';
import { adjustmentErrorKey, isForbidden } from './presenceReviewErrors';
import { shiftLabel } from './PresenceReviewTable';

const fmt = (iso: string): string => new Date(iso).toLocaleString('es-AR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
// Vermelho de erro AAA sobre branco (red-900, #7F1D1D: 10,4:1).
const ERRO = 'text-red-900';

/**
 * O espelho da ocorrência como a prestadora o vê: medido, extensão e ajuste, só LEITURA. Nenhuma linha — a medida muito menos — tem botão, link ou campo:
 * a coordenação corrige a hora lançando um AJUSTE, nunca mexendo no medido (spec 126 §7.4). O WF não devolve `note` aqui.
 */
export function TimeMirrorView({ mirror }: { mirror: TimeMirror }): JSX.Element {
  const { t } = useTranslation();
  const h = Math.floor(mirror.countedSeconds / 3600);
  const m = Math.floor((mirror.countedSeconds % 3600) / 60);
  return (
    <div data-testid="adjustment-mirror" className="mt-2 space-y-1 rounded-input bg-gray-200 p-3">
      <Text data-testid="adjustment-mirror-total" size="sm" weight="semibold" color="primary">{t('adminPresenceTime.mirror.counted', { h, m })}</Text>
      {mirror.incomplete !== 'NONE' && <Text size="sm" color="tertiary">{t(`adminPresenceTime.mirror.incomplete.${mirror.incomplete}`)}</Text>}
      {mirror.lines.length === 0 && <Text size="sm" color="tertiary">{t('adminPresenceTime.mirror.nothing')}</Text>}
      <ul className="mt-1 space-y-1">
        {mirror.lines.map((l, i) => (
          <li key={`${l.type}-${l.from}-${i}`} data-testid="adjustment-mirror-line" data-type={l.type}>
            <Text as="span" size="sm" color="primary">
              {t(`adminPresenceTime.mirror.types.${l.type}`)} · {fmt(l.from)}–{l.to ? fmt(l.to) : '…'} · {t(`adminPresenceTime.mirror.states.${l.state}`)}
              {' · '}
              {t(l.counts ? 'adminPresenceTime.mirror.counts' : 'adminPresenceTime.mirror.notCounts')}
            </Text>
          </li>
        ))}
      </ul>
    </div>
  );
}

type Carga = 'loading' | 'ready' | 'error' | 'forbidden';

export interface PendingAdjustmentsState {
  items: PendingAdjustment[];
  countries: string[];
  carga: Carga;
  country: string;
  setCountry: (c: string) => void;
  /** Relê a lista do attendance (read-back depois de decidir ou lançar). */
  reler: () => void;
}

/**
 * A lista de ajustes pendentes (spec 126 §7.4) mora na PÁGINA: a aba mostra a contagem antes de abrir. Só lê com `enabled` (= `presence_time:decide`);
 * a API também responde 403 sem a célula.
 */
export function usePendingAdjustments(enabled: boolean, recarga: number): PendingAdjustmentsState {
  const [page, setPage] = useState<PendingAdjustmentsPage>({ country: '', countries: [], items: [] });
  const [country, setCountry] = useState('');
  const [carga, setCarga] = useState<Carga>('loading');
  const [relido, setRelido] = useState(0);

  useEffect(() => {
    if (!enabled) return;
    let vivo = true;
    setCarga('loading');
    AdminPresenceReviewApiService.getPendingAdjustments(country || undefined)
      .then((p) => {
        if (!vivo) return;
        setPage(p);
        setCarga('ready');
      })
      .catch((err) => vivo && setCarga(isForbidden(err) ? 'forbidden' : 'error'));
    return () => {
      vivo = false;
    };
  }, [enabled, country, recarga, relido]);

  return { items: page.items, countries: page.countries, carga, country, setCountry, reler: () => setRelido((n) => n + 1) };
}

// Tinta `primary` (17,2:1 sobre branco); o cinza do cabeçalho do atom dá 4,7:1.
const CELL = 'align-top text-primary';
const DASH = '—';
const hhmm = (iso: string): string => { const d = new Date(iso); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };

interface Props {
  /** uid do ator logado: o aprovar/recusar do próprio ajuste fica DESABILITADO (o servidor recusa com 409 mesmo assim). */
  actorUid: string | undefined;
  state: PendingAdjustmentsState;
}

/** "Ajustes por aprobar" (spec 126 §7.4, F10): tabela Prestador/a · Turno · Desde–Hasta · Motivo · Nota · Lanzó · Acción. Só montado com `presence_time:decide`. */
export function PendingAdjustmentsPanel({ actorUid, state }: Props): JSX.Element {
  const { t } = useTranslation();
  const { items, countries, carga, country, setCountry, reler } = state;
  const [ocupado, setOcupado] = useState(false);
  const [erroKey, setErroKey] = useState<string | null>(null);
  const [aberto, setAberto] = useState<{ occurrenceId: string; mirror: TimeMirror | null; erroKey: string | null } | null>(null);

  const decidir = async (adjustmentId: string, decision: AdjustmentDecision) => {
    setOcupado(true);
    setErroKey(null);
    try {
      await AdminPresenceReviewApiService.decideAdjustment(adjustmentId, decision);
    } catch (err) {
      setErroKey(adjustmentErrorKey(err));
    } finally {
      setOcupado(false);
      reler(); // read-back: a lista vem do attendance, a tela não tira o item sozinha
    }
  };

  const verEspelho = async (occurrenceId: string) => {
    if (aberto?.occurrenceId === occurrenceId) {
      setAberto(null);
      return;
    }
    setAberto({ occurrenceId, mirror: null, erroKey: null });
    try {
      const mirror = await AdminPresenceReviewApiService.getTimeMirror(occurrenceId);
      setAberto((a) => (a?.occurrenceId === occurrenceId ? { occurrenceId, mirror, erroKey: null } : a));
    } catch (err) {
      setAberto((a) => (a?.occurrenceId === occurrenceId ? { occurrenceId, mirror: null, erroKey: adjustmentErrorKey(err) } : a));
    }
  };

  if (carga === 'forbidden') {
    return <Text role="alert" data-testid="adjustment-no-access" size="sm" weight="medium" color="inherit" className={ERRO}>{t('adminPresenceTime.noAccess')}</Text>;
  }
  return (
    <div data-testid="adjustments-panel" className="space-y-3">
      {countries.length > 1 && (
        <FormField label={t('adminPresenceTime.filterCountry')} labelSize="compact" htmlFor="adjustment-filter-country" className="max-w-xs">
          <Combobox
            inputSize="compact"
            valueClassName="text-primary"
            id="adjustment-filter-country"
            data-testid="adjustment-filter-country"
            options={countries.map((c) => ({ value: c, label: c }))}
            value={country || countries[0]}
            onChange={setCountry}
          />
        </FormField>
      )}
      {carga === 'loading' && <InlineLoadingState label={t('adminPresenceTime.loading')} />}
      {carga === 'error' && <Text as="div" role="alert" data-testid="adjustment-load-error" size="sm" weight="medium" color="inherit" className={ERRO}>{t('adminPresenceTime.errors.load')}</Text>}
      {erroKey && <Text as="div" role="alert" data-testid="adjustment-decision-error" size="sm" weight="medium" color="inherit" className={ERRO}>{t(erroKey)}</Text>}
      {carga === 'ready' && items.length === 0 && <Text data-testid="adjustment-empty" size="sm" color="tertiary">{t('adminPresenceTime.empty')}</Text>}
      {carga === 'ready' && items.length > 0 && (
        <Card rounded="lg" className="overflow-hidden border border-gray-600 p-4 shadow-sm">
          <Table className="min-w-[56rem]" data-testid="adjustments-table">
            <TableHeader>
              {(['worker', 'shift', 'range', 'reason', 'note', 'launchedBy', 'action'] as const).map((c) => (
                <TableHead key={c} scope="col" className="whitespace-nowrap text-primary">{t(`adminPresenceTime.columns.${c}`)}</TableHead>
              ))}
            </TableHeader>
            <TableBody>
              {items.map((it) => {
                const proprio = actorUid !== undefined && it.requestedByUid === actorUid;
                return (
                  <Fragment key={it.adjustmentId}>
                    <TableRow data-testid="adjustment-row" className="bg-white">
                      <TableCell className={CELL}>{it.workerName ?? DASH}</TableCell>
                      <TableCell className={CELL}>{shiftLabel(it)}</TableCell>
                      <TableCell className={CELL}>{hhmm(it.adjustedFrom)}–{hhmm(it.adjustedTo)}</TableCell>
                      <TableCell unwrapped className={CELL}>
                        <Badge tone="neutral">{t(`adminPresenceTime.reasons.${it.reasonCode}`, t('adminPresenceTime.reasons.UNKNOWN'))}</Badge>
                      </TableCell>
                      <TableCell unwrapped className={CELL}>
                        {it.note ? <Text data-testid="adjustment-row-note" size="sm" color="primary">{it.note}</Text> : <Text size="sm" color="primary">{DASH}</Text>}
                      </TableCell>
                      <TableCell className={CELL} data-testid="adjustment-launched-by">
                        {proprio ? t('adminPresenceTime.launchedBy.self') : it.requestedByName ?? t('adminPresenceTime.launchedBy.other')}
                      </TableCell>
                      <TableCell unwrapped className={CELL}>
                        <div className="flex flex-wrap gap-2">
                          <Button variant="outline" size="sm" data-testid="adjustment-mirror-toggle" onClick={() => void verEspelho(it.occurrenceId)}>
                            {t('adminPresenceTime.actions.mirror')}
                          </Button>
                          <Button variant="primary" size="sm" data-testid="adjustment-approve" disabled={proprio || ocupado} onClick={() => void decidir(it.adjustmentId, 'APPROVED')}>
                            {t('adminPresenceTime.actions.approve')}
                          </Button>
                          <Button variant="outline" size="sm" data-testid="adjustment-refuse" disabled={proprio || ocupado} onClick={() => void decidir(it.adjustmentId, 'REFUSED')}>
                            {t('adminPresenceTime.actions.refuse')}
                          </Button>
                        </div>
                        {proprio && <Text data-testid="adjustment-own-notice" size="xs" color="primary" className="mt-1">{t('adminPresenceTime.ownAdjustment')}</Text>}
                      </TableCell>
                    </TableRow>
                    {aberto?.occurrenceId === it.occurrenceId && (
                      <TableRow className="bg-white">
                        <TableCell unwrapped colSpan={7} className={CELL}>
                          {aberto.mirror === null && aberto.erroKey === null && <InlineLoadingState label={t('adminPresenceTime.loading')} />}
                          {aberto.erroKey && <Text role="alert" data-testid="adjustment-mirror-error" size="sm" weight="medium" color="inherit" className={ERRO}>{t(aberto.erroKey)}</Text>}
                          {aberto.mirror && <TimeMirrorView mirror={aberto.mirror} />}
                        </TableCell>
                      </TableRow>
                    )}
                  </Fragment>
                );
              })}
            </TableBody>
          </Table>
        </Card>
      )}
    </div>
  );
}
