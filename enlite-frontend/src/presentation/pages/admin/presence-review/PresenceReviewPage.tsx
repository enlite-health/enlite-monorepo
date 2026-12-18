/**
 * PresenceReviewPage — `/admin/presencia/revision` (emenda 077 §6): a fila de revisão de presença da coordenação. Atrás da célula
 * `presence_exception:review` (o Acesso Master a recebe pelo sync do catálogo). Molde: `PedidosIaPage` (gate por célula, estados carregando/erro,
 * filtros em Combobox). Sem a célula, a tela diz "Sin acceso" (não redireciona) e NÃO chama a API; a API também responde 403 (e a página cai no mesmo aviso).
 * O ESTADO (pendente/decidido) é do attendance: a tela não recalcula nada — depois de decidir, RELÊ a fila (read-back).
 */
import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useCellAccess, useHasCell } from '@presentation/hooks/useCellAccess';
import { useAdminAuthStore } from '@presentation/stores/adminAuthStore';
import { Button } from '@presentation/components/atoms/Button';
import { Combobox } from '@presentation/components/atoms/Combobox';
import { Heading } from '@presentation/components/atoms/Heading';
import { PageContainer } from '@presentation/components/atoms/PageContainer';
import { Text } from '@presentation/components/atoms/Text';
import { FormField } from '@presentation/components/molecules/FormField';
import { InlineLoadingState } from '@presentation/components/molecules/InlineLoadingState/InlineLoadingState';
import {
  AdminPresenceReviewApiService,
  REVIEW_KINDS,
  type PresenceDecision,
  type PresenceReviewItem,
  type ResolutionCode,
  type ReviewKind,
} from '@infrastructure/http/AdminPresenceReviewApiService';
import { PresenceReviewTable } from './PresenceReviewTable';
import { ResolutionDialog } from './ResolutionDialog';
import { AdjustmentDialog } from './AdjustmentDialog';
import { PendingAdjustmentsPanel } from './PendingAdjustmentsPanel';
import { PeriodClosePanel } from './PeriodClosePanel';
import { isForbidden, presenceReviewErrorKey } from './presenceReviewErrors';

// Tinta AAA (>= 7:1 sobre branco) dos filtros: o gatilho padrao do Combobox (gray-800, #737373) da 4,74:1.
const FILTRO_VALOR = 'text-primary';
const FILTRO_PLACEHOLDER = 'text-primary/70';
// Vermelho de erro AAA sobre branco (red-900, #7F1D1D: 10,4:1).
const ERRO = 'text-red-900';
// Aba sublinhada (molde: AdminMapPage.tabClass). O `!` vence o ghost do Button (border-0, h-10/px-4, texto primary), que o Tailwind emite depois.
const ABA = 'focus:!ring-0 focus-visible:!ring-2 hover:!bg-transparent !h-auto !rounded-b-none !rounded-t-md !px-4 !py-2 !border-b-2 !border-solid';
const ABA_ATIVA = '!border-primary !text-primary';
const ABA_INATIVA = '!border-transparent !text-primary/80 hover:!text-primary';

export function PresenceReviewPage(): JSX.Element {
  const { t } = useTranslation();
  const access = useCellAccess('presence_exception');
  const hasCell = useHasCell('presence_exception', 'review');
  const enforcement = useAdminAuthStore((s) => s.authz?.enforcement);
  // Ajuste de hora (spec 126): célula ausente = componente ausente (nem tenta a API). `request` lança; `decide` vê os pendentes e aprova/recusa.
  const canRequest = useHasCell('presence_time', 'request');
  const canDecide = useHasCell('presence_time', 'decide');
  const actorUid = useAdminAuthStore((s) => s.authz?.uid);
  const actorCountries = useAdminAuthStore((s) => s.authz?.countries);
  const [aba, setAba] = useState<'queue' | 'adjustments'>('queue');
  const [lancando, setLancando] = useState(false);
  const [lancado, setLancado] = useState(false);
  const [recargaAj, setRecargaAj] = useState(0);

  const [items, setItems] = useState<PresenceReviewItem[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [country, setCountry] = useState('');
  const [countries, setCountries] = useState<string[]>([]);
  const [kind, setKind] = useState<ReviewKind | ''>('');
  const [carga, setCarga] = useState<'loading' | 'ready' | 'error' | 'forbidden'>('loading');
  const [ocupado, setOcupado] = useState(false);
  const [modal, setModal] = useState<{ item: PresenceReviewItem; decision: PresenceDecision } | null>(null);
  const [modalErro, setModalErro] = useState<string | null>(null);
  const [recarga, setRecarga] = useState(0);

  // Com o engine do front LIGADO, sem a célula a tela nem tenta; com ele desligado, quem decide é a API (403 → "Sin acceso").
  const semAcesso = access.status === 'ready' && enforcement === 'on' && !hasCell;
  const pronto = access.status === 'ready' && !semAcesso;

  useEffect(() => {
    if (!pronto) return;
    let vivo = true;
    setCarga('loading');
    AdminPresenceReviewApiService.getQueue({ country: country || undefined, kind: kind || undefined })
      .then((page) => {
        if (!vivo) return;
        setItems(page.items);
        setNextCursor(page.nextCursor);
        setCountries(page.countries);
        setCarga('ready');
      })
      .catch((err) => vivo && setCarga(isForbidden(err) ? 'forbidden' : 'error'));
    return () => {
      vivo = false;
    };
  }, [pronto, country, kind, recarga]);

  const carregarMais = useCallback(async () => {
    if (!nextCursor) return;
    setOcupado(true);
    try {
      const page = await AdminPresenceReviewApiService.getQueue({ country: country || undefined, kind: kind || undefined, cursor: nextCursor });
      setItems((prev) => [...prev, ...page.items]);
      setNextCursor(page.nextCursor);
    } catch (err) {
      setCarga(isForbidden(err) ? 'forbidden' : 'error');
    } finally {
      setOcupado(false);
    }
  }, [nextCursor, country, kind]);

  const confirmar = async (code: ResolutionCode) => {
    if (!modal) return;
    setModalErro(null);
    setOcupado(true);
    try {
      await AdminPresenceReviewApiService.decide(modal.item.id, modal.decision, code);
      setModal(null);
      setRecarga((n) => n + 1); // read-back: a fila vem de novo do attendance, a tela não tira o item sozinha
    } catch (err) {
      if (isForbidden(err)) {
        setModal(null);
        setCarga('forbidden');
      } else {
        const key = presenceReviewErrorKey(err);
        setModalErro(key);
        if (key === 'admin.presenceReview.errors.alreadyDecided') setRecarga((n) => n + 1); // a fila já mudou: relê
      }
    } finally {
      setOcupado(false);
    }
  };

  if (access.status === 'idle' || access.status === 'loading') {
    return (
      <PageContainer>
        <InlineLoadingState label={t('admin.presenceReview.loading')} />
      </PageContainer>
    );
  }
  if (access.status === 'error') {
    return (
      <PageContainer>
        <Text as="div" role="alert" size="sm" weight="medium" color="inherit" className={ERRO}>{t('admin.presenceReview.authzError')}</Text>
      </PageContainer>
    );
  }
  if (semAcesso || carga === 'forbidden') {
    return (
      <PageContainer>
        <div data-testid="presence-no-access" role="alert" className="space-y-1">
          <Heading level={1}>{t('admin.presenceReview.noAccess.title')}</Heading>
          <Text size="sm" color="tertiary">{t('admin.presenceReview.noAccess.message')}</Text>
        </div>
      </PageContainer>
    );
  }

  return (
    <PageContainer>
      <div data-testid="presence-review-page" className="space-y-4">
        <div>
          <Heading level={1}>{t('admin.presenceReview.title')}</Heading>
          <Text size="sm" color="tertiary">{t('admin.presenceReview.subtitle')}</Text>
        </div>

        {(canDecide || canRequest) && (
          <div className="flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
            {canDecide ? (
              <div role="tablist" className="flex gap-1 border-b border-gray-200 sm:flex-1">
                {(['queue', 'adjustments'] as const).map((id) => (
                  <Button
                    key={id}
                    variant="ghost"
                    shape="rounded"
                    role="tab"
                    aria-selected={aba === id}
                    data-testid={`presence-tab-${id}`}
                    className={`${ABA} ${aba === id ? ABA_ATIVA : ABA_INATIVA}`}
                    onClick={() => setAba(id)}
                  >
                    <Text as="span" size="sm" weight="semibold" color="inherit">{t(`adminPresenceTime.tabs.${id}`)}</Text>
                  </Button>
                ))}
              </div>
            ) : <span />}
            {canRequest && (
              <Button variant="primary" size="dense" data-testid="adjustment-open" onClick={() => { setLancado(false); setLancando(true); }}>
                {t('adminPresenceTime.actions.launch')}
              </Button>
            )}
          </div>
        )}
        {lancado && <Text role="status" data-testid="adjustment-launched" size="sm" weight="medium" color="primary">{t('adminPresenceTime.launched')}</Text>}

        {canDecide && aba === 'adjustments' && <PendingAdjustmentsPanel actorUid={actorUid} recarga={recargaAj} />}
        {aba === 'queue' && (
          <>
            <div className="flex flex-wrap gap-3">
              <FormField label={t('admin.presenceReview.filters.kind')} labelSize="compact" htmlFor="presence-filter-kind" className="w-full sm:w-64">
                <Combobox
                  inputSize="compact"
                  valueClassName={FILTRO_VALOR}
                  placeholderClassName={FILTRO_PLACEHOLDER}
                  id="presence-filter-kind"
                  data-testid="presence-filter-kind"
                  options={REVIEW_KINDS.map((k) => ({ value: k, label: t(`admin.presenceReview.kinds.${k}`) }))}
                  value={kind}
                  onChange={(v) => setKind(v as ReviewKind | '')}
                  placeholder={t('admin.presenceReview.filters.allKinds')}
                  clearLabel={t('admin.presenceReview.filters.allKinds')}
                />
              </FormField>
              {countries.length > 1 && (
                <FormField label={t('admin.presenceReview.filters.country')} labelSize="compact" htmlFor="presence-filter-country" className="w-full sm:w-64">
                  <Combobox
                    inputSize="compact"
                    valueClassName={FILTRO_VALOR}
                    placeholderClassName={FILTRO_PLACEHOLDER}
                    id="presence-filter-country"
                    data-testid="presence-filter-country"
                    options={countries.map((c) => ({ value: c, label: c }))}
                    value={country || countries[0]}
                    onChange={setCountry}
                  />
                </FormField>
              )}
            </div>

            {carga === 'loading' && <InlineLoadingState label={t('admin.presenceReview.loading')} />}
            {carga === 'error' && (
              <Text as="div" role="alert" data-testid="presence-error" size="sm" weight="medium" color="inherit" className={ERRO}>{t('admin.presenceReview.errors.load')}</Text>
            )}
            {carga === 'ready' && items.length === 0 && (
              <Text data-testid="presence-empty" size="sm" color="tertiary">{t('admin.presenceReview.empty')}</Text>
            )}
            {carga === 'ready' && items.length > 0 && (
              <PresenceReviewTable items={items} ocupado={ocupado} onDecidir={(item, decision) => { setModalErro(null); setModal({ item, decision }); }} />
            )}
            {carga === 'ready' && nextCursor && (
              <Button variant="outline" size="dense" data-testid="presence-load-more" disabled={ocupado} onClick={() => void carregarMais()}>
                {t('admin.presenceReview.loadMore')}
              </Button>
            )}
          </>
        )}

        <PeriodClosePanel countries={actorCountries ?? []} />

        {modal && (
          <ResolutionDialog decision={modal.decision} enviando={ocupado} erroKey={modalErro} onConfirmar={(c) => void confirmar(c)} onCancelar={() => setModal(null)} />
        )}
        {lancando && (
          <AdjustmentDialog
            countries={actorCountries ?? []}
            onLancado={() => { setLancando(false); setLancado(true); setRecargaAj((n) => n + 1); }}
            onCancelar={() => setLancando(false)}
          />
        )}
      </div>
    </PageContainer>
  );
}
