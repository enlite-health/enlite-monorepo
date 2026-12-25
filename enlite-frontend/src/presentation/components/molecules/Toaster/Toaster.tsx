import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { CheckCircle2, AlertCircle, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useInRouterContext, useLocation } from 'react-router-dom';
import { Text } from '@presentation/components/atoms/Text';
import { useToastStore, type Toast } from '@presentation/stores/toastStore';

const AUTO_DISMISS_MS = 3000;
// F01: a failed save must stay readable long enough to act on it.
const ERROR_DISMISS_MS = 8000;

function ToastItem({ toast }: { toast: Toast }): JSX.Element {
  const { t } = useTranslation();
  const dismissToast = useToastStore((state) => state.dismissToast);

  const isError = toast.type === 'error';

  useEffect(() => {
    const timer = setTimeout(
      () => dismissToast(toast.id),
      isError ? ERROR_DISMISS_MS : AUTO_DISMISS_MS,
    );
    return () => clearTimeout(timer);
  }, [toast.id, isError, dismissToast]);

  const isWarning = toast.type === 'warning';
  const Icon = isError || isWarning ? AlertCircle : CheckCircle2;

  return (
    <div
      role="status"
      data-testid={`toast-${toast.type}`}
      className={`flex items-center gap-2 px-4 py-3 rounded-input shadow-lg border ${
        isError
          ? 'bg-red-50 border-red-200 text-red-700'
          : isWarning
            ? 'bg-amber-50 border-amber-200 text-amber-900'
            : 'bg-green-50 border-green-200 text-green-700'
      }`}
    >
      <Icon className="w-4 h-4 shrink-0" />
      <Text as="span" size="sm" color="inherit" className="flex-1">
        {toast.message}
      </Text>
      <button
        type="button"
        onClick={() => dismissToast(toast.id)}
        aria-label={t('common.close', 'Cerrar')}
        className="opacity-60 hover:opacity-100 transition-opacity"
      >
        <X className="w-3.5 h-3.5" />
      </button>
    </div>
  );
}

/** Drops success toasts when the route changes (F20); renders nothing. */
function ClearSuccessOnRouteChange(): null {
  const { pathname } = useLocation();
  const lastPathname = useRef(pathname);

  useEffect(() => {
    if (lastPathname.current === pathname) return;
    lastPathname.current = pathname;
    useToastStore.setState((state) => ({
      toasts: state.toasts.filter((toast) => toast.type !== 'success'),
    }));
  }, [pathname]);

  return null;
}

/**
 * Container global de toasts (notificações flutuantes). Renderizado uma vez em
 * App via portal no `document.body`. Os toasts vêm do `toastStore`; cada um se
 * auto-descarta após {@link AUTO_DISMISS_MS} ({@link ERROR_DISMISS_MS} no erro).
 * Toasts de sucesso não atravessam a navegação (F20): um "guardado" velho não aparece na home.
 */
export function Toaster(): JSX.Element | null {
  const toasts = useToastStore((state) => state.toasts);
  const inRouter = useInRouterContext();

  if (typeof document === 'undefined') return null;

  return (
    <>
      {inRouter && <ClearSuccessOnRouteChange />}
      {createPortal(
        <div className="fixed top-4 right-4 z-[100] flex w-full max-w-sm flex-col gap-2 pointer-events-none [&>*]:pointer-events-auto">
          {toasts.map((toast) => (
            <ToastItem key={toast.id} toast={toast} />
          ))}
        </div>,
        document.body,
      )}
    </>
  );
}
