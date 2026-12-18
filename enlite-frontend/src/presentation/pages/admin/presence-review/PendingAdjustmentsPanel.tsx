import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Combobox } from '@presentation/components/atoms/Combobox';
import {
  AdminPresenceReviewApiService,
  type AdjustmentDecision,
  type PendingAdjustment,
  type TimeMirror,
} from '@infrastructure/http/AdminPresenceReviewApiService';
import { adjustmentErrorKey, isForbidden } from './presenceReviewErrors';

const fmt = (iso: string): string => new Date(iso).toLocaleString('es-AR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
const BTN = 'min-h-[44px] rounded-lg border-2 border-[#262626] bg-white px-4 text-sm font-semibold text-[#262626] disabled:cursor-not-allowed disabled:opacity-60';

/**
 * O espelho da ocorrência como a prestadora o vê: medido, extensão e ajuste, só LEITURA. Nenhuma linha — a medida muito menos — tem botão, link ou campo:
 * a coordenação corrige a hora lançando um AJUSTE, nunca mexendo no medido (spec 126 §7.4). O WF não devolve `note` aqui.
 */
export function TimeMirrorView({ mirror }: { mirror: TimeMirror }): JSX.Element {
  const { t } = useTranslation();
  const h = Math.floor(mirror.countedSeconds / 3600);
  const m = Math.floor((mirror.countedSeconds % 3600) / 60);
  return (
    <div data-testid="adjustment-mirror" className="mt-2 rounded-lg bg-[#F5F5F5] p-3 text-sm text-[#1A1A1A]">
      <p data-testid="adjustment-mirror-total" className="font-semibold">{t('adminPresenceTime.mirror.counted', { h, m })}</p>
      {mirror.incomplete !== 'NONE' && <p className="text-[#404040]">{t(`adminPresenceTime.mirror.incomplete.${mirror.incomplete}`)}</p>}
      {mirror.lines.length === 0 && <p className="text-[#404040]">{t('adminPresenceTime.mirror.nothing')}</p>}
      <ul className="mt-1 space-y-1">
        {mirror.lines.map((l, i) => (
          <li key={`${l.type}-${l.from}-${i}`} data-testid="adjustment-mirror-line" data-type={l.type}>
            {t(`adminPresenceTime.mirror.types.${l.type}`)} · {fmt(l.from)}–{l.to ? fmt(l.to) : '…'} · {t(`adminPresenceTime.mirror.states.${l.state}`)}
            {' · '}
            {t(l.counts ? 'adminPresenceTime.mirror.counts' : 'adminPresenceTime.mirror.notCounts')}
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
    return <p data-testid="adjustment-no-access" role="alert" className="text-sm font-medium text-[#7A0C0C]">{t('adminPresenceTime.noAccess')}</p>;
  }
  return (
    <div data-testid="adjustments-panel" className="space-y-3">
      {countries.length > 1 && (
        <div className="flex max-w-xs flex-col gap-1 text-sm font-medium text-[#262626]">
          <label htmlFor="adjustment-filter-country">{t('adminPresenceTime.filterCountry')}</label>
          <Combobox
            valueClassName="text-[#262626]"
            id="adjustment-filter-country"
            data-testid="adjustment-filter-country"
            options={countries.map((c) => ({ value: c, label: c }))}
            value={country || countries[0]}
            onChange={setCountry}
          />
        </div>
      )}
      {carga === 'loading' && <p className="text-sm text-[#404040]">{t('adminPresenceTime.loading')}</p>}
      {carga === 'error' && <div role="alert" data-testid="adjustment-load-error" className="text-sm font-medium text-[#7A0C0C]">{t('adminPresenceTime.errors.load')}</div>}
      {erroKey && <div role="alert" data-testid="adjustment-decision-error" className="text-sm font-medium text-[#7A0C0C]">{t(erroKey)}</div>}
      {carga === 'ready' && items.length === 0 && <p data-testid="adjustment-empty" className="text-sm text-[#404040]">{t('adminPresenceTime.empty')}</p>}
      {carga === 'ready' && items.length > 0 && (
        <ul className="space-y-3">
          {items.map((it) => {
            const proprio = actorUid !== undefined && it.requestedByUid === actorUid;
            return (
              <li key={it.adjustmentId} data-testid="adjustment-row" className="rounded-[14px] border-2 border-[#D4D4D4] bg-white p-3 text-sm text-[#1A1A1A]">
                <p className="font-semibold">{it.onDate} · {fmt(it.adjustedFrom)}–{fmt(it.adjustedTo)}</p>
                <p>{t(`adminPresenceTime.reasons.${it.reasonCode}`, t('adminPresenceTime.reasons.UNKNOWN'))}</p>
                {it.note && <p data-testid="adjustment-row-note" className="text-[#404040]">{it.note}</p>}
                {proprio && <p data-testid="adjustment-own-notice" className="text-xs text-[#404040]">{t('adminPresenceTime.ownAdjustment')}</p>}
                <div className="mt-2 flex flex-col gap-2 sm:flex-row">
                  <button type="button" data-testid="adjustment-mirror-toggle" className={BTN} onClick={() => void verEspelho(it.occurrenceId)}>
                    {t('adminPresenceTime.actions.mirror')}
                  </button>
                  <button type="button" data-testid="adjustment-approve" className={BTN} disabled={proprio || ocupado} onClick={() => void decidir(it.adjustmentId, 'APPROVED')}>
                    {t('adminPresenceTime.actions.approve')}
                  </button>
                  <button type="button" data-testid="adjustment-refuse" className={BTN} disabled={proprio || ocupado} onClick={() => void decidir(it.adjustmentId, 'REFUSED')}>
                    {t('adminPresenceTime.actions.refuse')}
                  </button>
                </div>
                {aberto?.occurrenceId === it.occurrenceId && (
                  <>
                    {aberto.mirror === null && aberto.erroKey === null && <p className="mt-2 text-xs text-[#404040]">{t('adminPresenceTime.loading')}</p>}
                    {aberto.erroKey && <p role="alert" data-testid="adjustment-mirror-error" className="mt-2 text-sm font-medium text-[#7A0C0C]">{t(aberto.erroKey)}</p>}
                    {aberto.mirror && <TimeMirrorView mirror={aberto.mirror} />}
                  </>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
