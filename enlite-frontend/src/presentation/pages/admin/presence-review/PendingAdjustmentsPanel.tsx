import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Badge } from '@presentation/components/atoms/Badge';
import { Button } from '@presentation/components/atoms/Button';
import { Combobox } from '@presentation/components/atoms/Combobox';
import { Text } from '@presentation/components/atoms/Text';
import { FormField } from '@presentation/components/molecules/FormField';
import { InlineLoadingState } from '@presentation/components/molecules/InlineLoadingState/InlineLoadingState';
import { Card } from '@presentation/components/organisms/Card';
import {
  AdminPresenceReviewApiService,
  type AdjustmentDecision,
  type PendingAdjustment,
  type TimeMirror,
} from '@infrastructure/http/AdminPresenceReviewApiService';
import { adjustmentErrorKey, isForbidden } from './presenceReviewErrors';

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

interface Props {
  /** uid do ator logado: o aprovar/recusar do próprio ajuste fica DESABILITADO (o servidor recusa com 409 mesmo assim). */
  actorUid: string | undefined;
  /** Muda quando a página lançou um ajuste: relê a lista (read-back). */
  recarga: number;
}

/** "Ajustes pendentes" (spec 126 §7.4). Só é montado por quem tem `presence_time:decide`; a API também responde 403 sem ela. */
export function PendingAdjustmentsPanel({ actorUid, recarga }: Props): JSX.Element {
  const { t } = useTranslation();
  const [items, setItems] = useState<PendingAdjustment[]>([]);
  const [countries, setCountries] = useState<string[]>([]);
  const [country, setCountry] = useState('');
  const [carga, setCarga] = useState<'loading' | 'ready' | 'error' | 'forbidden'>('loading');
  const [relido, setRelido] = useState(0);
  const [ocupado, setOcupado] = useState(false);
  const [erroKey, setErroKey] = useState<string | null>(null);
  const [aberto, setAberto] = useState<{ occurrenceId: string; mirror: TimeMirror | null; erroKey: string | null } | null>(null);

  useEffect(() => {
    let vivo = true;
    setCarga('loading');
    AdminPresenceReviewApiService.getPendingAdjustments(country || undefined)
      .then((page) => {
        if (!vivo) return;
        setItems(page.items);
        setCountries(page.countries);
        setCarga('ready');
      })
      .catch((err) => vivo && setCarga(isForbidden(err) ? 'forbidden' : 'error'));
    return () => {
      vivo = false;
    };
  }, [country, recarga, relido]);

  const decidir = async (adjustmentId: string, state: AdjustmentDecision) => {
    setOcupado(true);
    setErroKey(null);
    try {
      await AdminPresenceReviewApiService.decideAdjustment(adjustmentId, state);
    } catch (err) {
      setErroKey(adjustmentErrorKey(err));
    } finally {
      setOcupado(false);
      setRelido((n) => n + 1); // read-back: a lista vem do attendance, a tela não tira o item sozinha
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
        <ul className="space-y-3">
          {items.map((it) => {
            const proprio = actorUid !== undefined && it.requestedByUid === actorUid;
            return (
              <li key={it.adjustmentId} data-testid="adjustment-row">
                <Card rounded="md" className="space-y-1 border border-gray-600 p-3 shadow-sm">
                  <Text size="sm" weight="semibold" color="primary">{it.onDate} · {fmt(it.adjustedFrom)}–{fmt(it.adjustedTo)}</Text>
                  <div>
                    <Badge tone="neutral">{t(`adminPresenceTime.reasons.${it.reasonCode}`, t('adminPresenceTime.reasons.UNKNOWN'))}</Badge>
                  </div>
                  {it.note && <Text data-testid="adjustment-row-note" size="sm" color="tertiary">{it.note}</Text>}
                  {proprio && <Text data-testid="adjustment-own-notice" size="xs" color="tertiary">{t('adminPresenceTime.ownAdjustment')}</Text>}
                  <div className="flex flex-col gap-2 pt-1 sm:flex-row">
                    <Button variant="outline" size="dense" data-testid="adjustment-mirror-toggle" onClick={() => void verEspelho(it.occurrenceId)}>
                      {t('adminPresenceTime.actions.mirror')}
                    </Button>
                    <Button variant="outline" size="dense" data-testid="adjustment-approve" disabled={proprio || ocupado} onClick={() => void decidir(it.adjustmentId, 'APPROVED')}>
                      {t('adminPresenceTime.actions.approve')}
                    </Button>
                    <Button variant="outline" size="dense" data-testid="adjustment-refuse" disabled={proprio || ocupado} onClick={() => void decidir(it.adjustmentId, 'REFUSED')}>
                      {t('adminPresenceTime.actions.refuse')}
                    </Button>
                  </div>
                  {aberto?.occurrenceId === it.occurrenceId && (
                    <>
                      {aberto.mirror === null && aberto.erroKey === null && <InlineLoadingState label={t('adminPresenceTime.loading')} />}
                      {aberto.erroKey && <Text role="alert" data-testid="adjustment-mirror-error" size="sm" weight="medium" color="inherit" className={`mt-2 ${ERRO}`}>{t(aberto.erroKey)}</Text>}
                      {aberto.mirror && <TimeMirrorView mirror={aberto.mirror} />}
                    </>
                  )}
                </Card>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
