import { useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { CheckCircle2, X } from 'lucide-react';
import { Button } from '@presentation/components/atoms/Button';
import { Heading } from '@presentation/components/atoms/Heading';
import { Text } from '@presentation/components/atoms/Text';
import { useWorkerApi } from '@presentation/hooks/useWorkerApi';
import { registrationVerdict } from '@presentation/utils/workerProgressValidation';
import { buildPendingRows } from '@presentation/utils/pendingRows';
import type { WorkerProgressResponse } from '@infrastructure/http/WorkerApiService';
import { MissingFieldsList } from '@presentation/components/molecules/MissingFieldsList';
import { buildProfileUrl, destinationFor, labelKeyFor, phoneStepOf, type TabId } from '@presentation/utils/incompleteFieldDestinations';

interface ProfileCompletionSummaryProps {
  /** Fecha o resumo e volta a editar o perfil. */
  onClose: () => void;
  /** Leva direto à aba pendente dentro do perfil. */
  onGoToTab: (tab: TabId) => void;
}

/**
 * Resumo de finalização do cadastro do prestador (P0 do UX review).
 *
 * Fecha o ciclo do fluxo: ao tocar "Finalizar" na última aba, o prestador vê
 * o que ainda falta (com link direto pra cada aba pendente) ou a confirmação
 * de que o cadastro está completo + CTA pra ver vacantes. Spec 131 (F14): usa o
 * MESMO modelo da home (`buildPendingRows`, "Te faltan N pasos", sem percentual).
 * F15: é um diálogo acessível (`role="dialog"`, Esc fecha).
 *
 * Ver ebrain:docs/arquitetura/repos/infra/docs/features/worker-registration-ux/ux-review-2026-06-28.md.
 */
export function ProfileCompletionSummary({
  onClose,
  onGoToTab,
}: ProfileCompletionSummaryProps): JSX.Element {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { getProgress, getAvailability } = useWorkerApi();

  const [workerData, setWorkerData] = useState<WorkerProgressResponse | null>(null);
  const [isLoading, setIsLoading] = useState(true);

  // spec 130: one verdict, decided by the server (`missingFields`), the same one the home uses.
  const verdict = registrationVerdict(workerData?.missingFields);
  const isComplete = verdict === 'complete';
  const titleId = useId();

  // F15: Esc closes the dialog from anywhere (focus may still be on the page behind it).
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  useEffect(() => {
    let cancelled = false;
    const load = async (): Promise<void> => {
      try {
        const [data, availability] = await Promise.all([
          getProgress(),
          getAvailability(),
        ]);
        if (cancelled) return;
        setWorkerData({
          ...data,
          availability: availability.length > 0 ? { slots: availability } : undefined,
        });
      } catch {
        if (!cancelled) setWorkerData(null);
      } finally {
        if (!cancelled) setIsLoading(false);
      }
    };
    load();
    return () => { cancelled = true; };
  }, [getProgress, getAvailability]);

  // `phone_unverified` has its own row below (verify button); the list shows everything else.
  // F14: N counts the rows the home shows (same function, same server `missingFields`), never tokens or a percentage.
  const pendingCount = buildPendingRows(workerData?.missingFields ?? [], workerData?.profession).length;
  const listedTokens = (workerData?.missingFields ?? []).filter((token) => token !== 'phone_unverified');

  const goToField = (token: string): void => {
    onClose();
    navigate(buildProfileUrl(destinationFor(token)));
  };

  // Passo "Tu celular" (emenda 077 §7.4): pendente na ficha nova; PRONTO com selo "Sin verificar"
  // e botão "Verificar" na ficha legada (o servidor tirou `phone_unverified`, o estado segue `unverified`).
  const phoneStep = workerData ? phoneStepOf(workerData) : null;
  const phoneIsPending = phoneStep?.status === 'pending' && phoneStep.badge === 'unverified';
  const phoneIsLegacyUnverified = phoneStep?.status === 'ready' && phoneStep.badge === 'unverified';
  const phoneRow =
    phoneIsPending || phoneIsLegacyUnverified ? (
      <div
        className="flex items-center gap-2 rounded-lg border border-gray-200 px-3 py-2"
        data-testid="summary-phone-step"
        data-status={phoneIsPending ? 'pending' : 'ready'}
      >
        <Text as="span" size="sm" weight="medium" color="primary" className="flex-1">
          {phoneIsPending ? t(labelKeyFor('phone_unverified') as string) : t('phoneVerification.stepLabel')}
        </Text>
        {phoneIsLegacyUnverified && (
          <Text as="span" size="xs" weight="medium" color="muted" data-testid="summary-phone-badge">
            {t('phoneVerification.badge.unverified')}
          </Text>
        )}
        <Button type="button" variant="outline" size="sm" data-testid="summary-phone-verify" onClick={() => onGoToTab('general')}>
          {t('phoneVerification.verifyButton')}
        </Button>
      </div>
    ) : null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black bg-opacity-50 p-4"
      onClick={onClose}
      data-testid="profile-completion-summary"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="bg-white rounded-2xl shadow-xl max-w-lg w-full max-h-[85vh] overflow-y-auto p-6"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between mb-4">
          <Heading level={2} weight="semibold" color="primary" id={titleId}>
            {t('profile.summary.title', 'Resumen de tu registro')}
          </Heading>
          <button
            type="button"
            onClick={onClose}
            aria-label={t('common.close', 'Cerrar')}
            data-testid="summary-close"
            className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-full hover:bg-gray-100 transition-colors"
          >
            <X className="w-5 h-5 text-gray-500" />
          </button>
        </div>

        {isLoading ? (
          <div className="animate-pulse space-y-3" data-testid="summary-loading">
            <div className="h-6 bg-gray-200 rounded w-2/3" />
            <div className="h-24 bg-gray-200 rounded" />
          </div>
        ) : isComplete ? (
          <div className="flex flex-col items-center text-center gap-3 py-4" data-testid="summary-complete">
            <CheckCircle2 className="w-14 h-14 text-green-500" />
            <Heading level={3} weight="semibold" color="secondary">
              {t('profile.summary.allDone', '¡Tu registro está completo!')}
            </Heading>
            <Text size="sm" color="muted">
              {t('profile.summary.allDoneBody', 'Ya podés postularte a las vacantes disponibles.')}
            </Text>
            <Button
              type="button"
              variant="primary"
              size="md"
              className="mt-2"
              data-testid="summary-view-vacancies"
              onClick={() => navigate('/', { state: { fromSummary: true } })}
            >
              {t('profile.summary.viewVacancies', 'Ver vacantes')}
            </Button>
            {phoneRow}
          </div>
        ) : (
          <div className="flex flex-col gap-4" data-testid="summary-pending">
            <div className="flex flex-col gap-2">
              <Text size="sm" weight="semibold" color="primary" data-testid="summary-pending-title">
                {t('profile.pendingTasks.title', { count: pendingCount })}
              </Text>
              {verdict === 'unknown' ? (
                <Text size="sm" color="muted" data-testid="summary-unknown">
                  {t('profile.summary.unknown', 'No pudimos verificar tu registro ahora. Intentá de nuevo en unos minutos.')}
                </Text>
              ) : (
                <div data-clarity-mask="True" data-testid="summary-missing-fields">
                  <MissingFieldsList tokens={listedTokens} onSelect={goToField} />
                </div>
              )}
              {phoneRow}
            </div>
          </div>
        )}

        {!isLoading && (
          <div className="flex justify-end gap-3 pt-2">
            <Button type="button" variant="ghost" size="sm" onClick={onClose} data-testid="summary-keep-editing">
              {t('profile.summary.keepEditing', 'Seguir editando')}
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}
