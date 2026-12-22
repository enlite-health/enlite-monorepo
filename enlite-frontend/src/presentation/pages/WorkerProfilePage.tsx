import { useState, useEffect, useRef, useCallback } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router-dom';
import { useAuth } from '@presentation/hooks/useAuth';
import {
  useWorkerRegistrationStore,
  getWorkerStorageKey,
} from '@presentation/stores/workerRegistrationStore';
import { useWorkerApi } from '@presentation/hooks/useWorkerApi';
import { AppLayout } from '@presentation/components/templates/DashboardLayout';
import { useWorkerNavItems } from '@presentation/config/workerNavigation';
import { GeneralInfoTab } from './tabs/GeneralInfoTab';
import { ServiceAddressTab, type BeforeNextGuard } from './tabs/ServiceAddressTab';
import { AvailabilityTab } from './tabs/AvailabilityTab';
import { DocumentsTab } from './tabs/DocumentsTab';
import { Heading } from '@presentation/components/atoms/Heading';
import { Text } from '@presentation/components/atoms/Text';
import { ProfileWizardFooter } from '@presentation/components/molecules/ProfileWizardFooter';
import { ProfileCompletionSummary } from '@presentation/components/organisms/ProfileCompletionSummary';
import type { TabId } from '@presentation/utils/incompleteFieldDestinations';
import { WorkerInitOutcomePanel } from '@presentation/components/features/auth/WorkerInitOutcomePanel';
import { runWorkerInit, type WorkerInitOutcome } from '@presentation/utils/workerInitOutcome';

const VALID_TABS: TabId[] = ['general', 'address', 'availability', 'documents'];

/** Classe de highlight transitório aplicado ao alvo do focus */
const HIGHLIGHT_CLASS = 'ring-2 ring-primary ring-offset-2 rounded';
/** Duração do highlight em ms */
const HIGHLIGHT_DURATION_MS = 2000;

function isValidTab(value: string | null): value is TabId {
  return VALID_TABS.includes(value as TabId);
}

export function WorkerProfilePage(): JSX.Element {
  const { t } = useTranslation();
  const { user, logout } = useAuth();
  const navItems = useWorkerNavItems();
  const { getProgress, initWorker } = useWorkerApi();
  const [searchParams] = useSearchParams();

  // Use individual selectors to prevent re-renders
  const setMode = useWorkerRegistrationStore((state) => state.setMode);
  const updateGeneralInfo = useWorkerRegistrationStore((state) => state.updateGeneralInfo);
  const setReadonlyFields = useWorkerRegistrationStore((state) => state.setReadonlyFields);
  const hydrateFromServer = useWorkerRegistrationStore((state) => state.hydrateFromServer);
  const profilePhoto = useWorkerRegistrationStore((state) => state.data.generalInfo.profilePhoto);

  const tabParam = searchParams.get('tab');
  const focusParam = searchParams.get('focus');

  const [activeTab, setActiveTab] = useState<TabId>(
    isValidTab(tabParam) ? tabParam : 'general',
  );
  const [isInitializing, setIsInitializing] = useState(true);
  const [initError, setInitError] = useState<string | null>(null);
  // DP-20: init que não deu `ok` (código do claim, e-mail não verificado, 429) — o mesmo painel do 1º login.
  const [initOutcome, setInitOutcome] = useState<Exclude<WorkerInitOutcome, { kind: 'ok' }> | null>(null);
  const [initAttempt, setInitAttempt] = useState(0);
  const retryInit = (): void => { setInitOutcome(null); setInitAttempt((n) => n + 1); };
  // Só há wizard com ficha (progress lido ou init `ok`): sem ela cada salvamento das abas volta 403.
  const [hasWorker, setHasWorker] = useState(false);
  const [showSummary, setShowSummary] = useState(false);

  const didRekey = useRef(false);
  useEffect(() => {
    if (!user || didRekey.current) return;
    didRekey.current = true;
    const storageKey = getWorkerStorageKey(user.id);
    const previousRaw = localStorage.getItem('worker-registration-anonymous');
    if (previousRaw && !localStorage.getItem(storageKey)) {
      localStorage.setItem(storageKey, previousRaw);
      localStorage.removeItem('worker-registration-anonymous');
    }
  }, [user]);

  useEffect(() => {
    if (!user?.id) return;

    let cancelled = false;

    const init = async () => {
      setIsInitializing(true);
      setInitError(null);
      setHasWorker(false);
      setMode('self');

      try {
        const progress = await getProgress();
        if (!cancelled) {
          hydrateFromServer(progress);
          setReadonlyFields(['email', 'fullName']);
          setHasWorker(true);
        }
      } catch {
        try {
          const outcome = await runWorkerInit(() => initWorker({}));
          if (!cancelled && outcome.kind !== 'ok') setInitOutcome(outcome);
          const newWorker = outcome.kind === 'ok' ? outcome.response.worker : null;
          if (!cancelled && newWorker) {
            hydrateFromServer(newWorker);
            updateGeneralInfo({
              email: user.email,
              fullName: user.name || '',
            });
            setReadonlyFields(['email']);
            setHasWorker(true);
          }
        } catch (err) {
          if (!cancelled) {
            setInitError(
              err instanceof Error ? err.message : t('workerRegistration.errorInit'),
            );
          }
        }
      } finally {
        if (!cancelled) setIsInitializing(false);
      }
    };

    init();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id, initAttempt]);

  // Sync tab from searchParams when they change (e.g., deep link from modal)
  useEffect(() => {
    if (isValidTab(tabParam)) {
      setActiveTab(tabParam);
    }
  }, [tabParam]);

  // Scroll and highlight the focus target after tab renders
  useEffect(() => {
    if (isInitializing || !focusParam) return;

    // Small delay to let the tab content render
    const timer = setTimeout(() => {
      let target: Element | null = null;

      if (activeTab === 'documents') {
        target = document.querySelector(`[data-testid="doc-slot-${focusParam}"]`);
      } else {
        target = document.getElementById(focusParam);
      }

      if (!target) return;

      target.scrollIntoView({ behavior: 'smooth', block: 'center' });
      // 131 F04: the home button lands ON the field, so keyboard focus goes there too (no-op on non-focusable wrappers).
      if (activeTab !== 'documents') (target as HTMLElement).focus({ preventScroll: true });

      // Apply transitional highlight
      target.classList.add(...HIGHLIGHT_CLASS.split(' '));
      const removeHighlight = setTimeout(() => {
        target?.classList.remove(...HIGHLIGHT_CLASS.split(' '));
      }, HIGHLIGHT_DURATION_MS);

      return () => clearTimeout(removeHighlight);
    }, 150);

    return () => clearTimeout(timer);
  }, [activeTab, focusParam, isInitializing]);

  const tabs: { id: TabId; label: string }[] = [
    { id: 'general', label: t('profile.tabs.general', 'Informações Gerais') },
    { id: 'address', label: t('profile.tabs.address', 'Endereço de Atendimento') },
    { id: 'availability', label: t('profile.tabs.availability', 'Disponibilidade') },
    { id: 'documents', label: t('profile.tabs.documents', 'Documentos') },
  ];

  const currentTabIndex = tabs.findIndex((tab) => tab.id === activeTab);

  // Gate opcional registrado pela aba ativa: se devolver false, o Siguiente
  // (footer e carousel mobile) não avança. Hoje só a aba de endereço registra
  // — sem dirección o prestador pulava a etapa e nunca voltava a preenchê-la.
  const beforeNextGuardRef = useRef<BeforeNextGuard | null>(null);

  const registerBeforeNextGuard = useCallback((guard: BeforeNextGuard | null): void => {
    beforeNextGuardRef.current = guard;
  }, []);

  const goToPrevTab = (): void => {
    if (currentTabIndex > 0) {
      setActiveTab(tabs[currentTabIndex - 1].id);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };

  const goToNextTab = (): void => {
    void (async () => {
      if (beforeNextGuardRef.current && !(await beforeNextGuardRef.current())) return;
      if (currentTabIndex < tabs.length - 1) {
        setActiveTab(tabs[currentTabIndex + 1].id);
        window.scrollTo({ top: 0, behavior: 'smooth' });
      }
    })();
  };

  const handleFinish = (): void => {
    setShowSummary(true);
  };

  const handleGoToTab = (tab: TabId): void => {
    setShowSummary(false);
    setActiveTab(tab);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const renderTabContent = () => {
    switch (activeTab) {
      case 'general':
        return <GeneralInfoTab />;
      case 'address':
        return <ServiceAddressTab registerBeforeNextGuard={registerBeforeNextGuard} />;
      case 'availability':
        return <AvailabilityTab />;
      case 'documents':
        return <DocumentsTab />;
      default:
        return <GeneralInfoTab />;
    }
  };

  return (
    <AppLayout navItems={navItems} userName={user?.name || t('common.userFallback')} userAvatar={profilePhoto || undefined}>
      <div className="max-w-4xl mx-auto">
        <Heading level={1} weight="semibold" color="secondary" className="mb-6">
          {t('profile.title', 'Meu Perfil')}
        </Heading>

        {initOutcome && user && (
          <WorkerInitOutcomePanel
            outcome={initOutcome}
            authUid={user.id}
            email={user.email}
            onResolved={retryInit}
            onRetry={retryInit}
            // Fechou o código sem confirmar: segue sem ficha, então sem wizard — sai da sessão (a rota protegida leva ao /login).
            onCancel={() => { setInitOutcome(null); void logout(); }}
          />
        )}

        {initError && (
          <div className="mb-6 p-4 rounded-lg bg-red-100 border border-red-400 text-red-700">
            {initError}
            <button
              onClick={() => window.location.reload()}
              className="ml-4 underline font-semibold"
            >
              {t('workerRegistration.retry')}
            </button>
          </div>
        )}

        {isInitializing ? (
          <div className="animate-pulse space-y-4">
            <div className="h-10 bg-gray-200 rounded-lg w-full" />
            <div className="h-64 bg-gray-200 rounded-lg w-full" />
          </div>
        ) : hasWorker && (
          <>
            {/* Mobile: carousel de navegação entre tabs */}
            <div
              data-testid="tab-mobile-nav"
              className="flex items-center justify-between mb-6 md:hidden"
            >
              <button
                onClick={goToPrevTab}
                disabled={currentTabIndex === 0}
                data-testid="tab-prev"
                aria-label={t('common.previous', 'Anterior')}
                className="p-2 rounded-full hover:bg-gray-100 disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
              >
                <ChevronLeft className="w-5 h-5 text-primary" />
              </button>

              <span data-testid="tab-current-label" className="text-center flex-1 px-2">
                <Text as="span" size="sm" weight="semibold" color="primary">
                  {tabs[currentTabIndex].label}
                </Text>
              </span>

              <button
                onClick={goToNextTab}
                disabled={currentTabIndex === tabs.length - 1}
                data-testid="tab-next"
                aria-label={t('common.next', 'Siguiente')}
                className="p-2 rounded-full hover:bg-gray-100 disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
              >
                <ChevronRight className="w-5 h-5 text-primary" />
              </button>
            </div>

            {/* Desktop: barra horizontal de tabs */}
            <div
              data-testid="tab-desktop-nav"
              className="hidden md:block border-b border-gray-200 mb-6"
            >
              <nav className="flex space-x-8" aria-label="Tabs">
                {tabs.map((tab) => {
                  const isActive = activeTab === tab.id;
                  return (
                    <button
                      key={tab.id}
                      data-testid={`tab-btn-${tab.id}`}
                      onClick={() => setActiveTab(tab.id)}
                      className={`
                        py-4 px-1 border-b-2 whitespace-nowrap transition-colors
                        ${isActive
                          ? 'border-primary'
                          : 'border-transparent hover:border-gray-300'
                        }
                      `}
                      aria-current={isActive ? 'page' : undefined}
                    >
                      <Text
                        as="span"
                        size="sm"
                        weight="medium"
                        color={isActive ? 'primary' : 'secondary'}
                      >
                        {tab.label}
                      </Text>
                    </button>
                  );
                })}
              </nav>
            </div>

            {/* Tab Content + rodapé de navegação no mesmo container.
                O autosave de cada aba persiste em cada blur (toast confirma);
                não há mais botão "Guardar" — o rodapé conduz o fluxo entre
                etapas (Atrás/Siguiente) e Finalizar na última aba. */}
            <div className="bg-white rounded-lg shadow-sm p-6">
              {renderTabContent()}

              <ProfileWizardFooter
                isFirst={currentTabIndex === 0}
                isLast={currentTabIndex === tabs.length - 1}
                onPrev={goToPrevTab}
                onNext={goToNextTab}
                onFinish={handleFinish}
              />
            </div>
          </>
        )}
      </div>

      {showSummary && (
        <ProfileCompletionSummary
          onClose={() => setShowSummary(false)}
          onGoToTab={handleGoToTab}
        />
      )}
    </AppLayout>
  );
}
