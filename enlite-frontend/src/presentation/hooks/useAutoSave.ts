import { useCallback, useRef, useEffect, useState } from 'react';

export type AutoSaveStatus = 'idle' | 'saving' | 'saved' | 'error';

/**
 * Trigger returned by `useAutoSave`. Accepts any argument so it can be passed straight to
 * `onBlur`/`onChange`; a NUMBER argument overrides the debounce delay for that call (typing uses
 * a longer one than blur). `status` is the last save outcome (optional: test doubles of the hook return a bare function), for the tab's "Guardando…/Guardado".
 */
export type AutoSaveTrigger = ((delayMs?: unknown) => void) & { status?: AutoSaveStatus };

/**
 * Hook that debounces auto-save calls on blur/change events.
 * Uses a ref for saveFn so it always invokes the latest closure.
 *
 * A failed save is marked pending and re-sent when the browser fires `online`; a pending
 * debounce is flushed when the page goes to the background (`visibilitychange=hidden`).
 */
export function useAutoSave(
  saveFn: () => Promise<void>,
  delay = 500,
  onError?: (error: unknown) => void,
): AutoSaveTrigger {
  const saveFnRef = useRef(saveFn);
  saveFnRef.current = saveFn;
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;

  const timeoutRef = useRef<ReturnType<typeof setTimeout>>();
  const isSavingRef = useRef(false);
  const pendingSaveRef = useRef(false);
  // Last save failed: the value is still only on screen, so `online` must re-send it.
  const failedRef = useRef(false);
  const [status, setStatus] = useState<AutoSaveStatus>('idle');

  const executeSave = useCallback(async () => {
    if (isSavingRef.current) {
      pendingSaveRef.current = true;
      return;
    }

    isSavingRef.current = true;
    setStatus('saving');
    try {
      await saveFnRef.current();
      failedRef.current = false;
      setStatus('saved');
    } catch (error) {
      failedRef.current = true;
      setStatus('error');
      console.error('[AutoSave] Failed:', error);
      onErrorRef.current?.(error);
    } finally {
      isSavingRef.current = false;
      if (pendingSaveRef.current) {
        pendingSaveRef.current = false;
        executeSave();
      }
    }
  }, []);

  const triggerSave = useCallback(
    (delayMs?: unknown) => {
      if (timeoutRef.current) clearTimeout(timeoutRef.current);
      timeoutRef.current = setTimeout(executeSave, typeof delayMs === 'number' ? delayMs : delay);
    },
    [executeSave, delay],
  );

  useEffect(() => {
    const flushPending = (): void => {
      if (!timeoutRef.current) return;
      clearTimeout(timeoutRef.current);
      timeoutRef.current = undefined;
      void executeSave();
    };
    const onOnline = (): void => {
      if (failedRef.current) void executeSave();
    };
    const onVisibility = (): void => {
      if (document.visibilityState === 'hidden') flushPending();
    };
    window.addEventListener('online', onOnline);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('online', onOnline);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [executeSave]);

  // Ao desmontar, o save pendente é ENVIADO, não descartado.
  //
  // A versão anterior só fazia `clearTimeout`, e isso perdia dado de verdade: quem
  // mexe num campo e troca de aba (ou fecha a página) dentro da janela de debounce
  // ficava sem gravação nenhuma — sem erro, sem aviso. Como estas telas não têm botão
  // Guardar, o autosave é a ÚNICA chance de persistir; descartá-lo é perder o que a
  // pessoa acabou de digitar.
  //
  // `executeSave` usa refs (nunca estado do componente), então rodar depois do
  // unmount é seguro. O erro é engolido de propósito: não há mais tela para mostrar
  // toast, e deixar a promise rejeitar viraria unhandled rejection.
  useEffect(() => {
    return () => {
      if (!timeoutRef.current) return;
      clearTimeout(timeoutRef.current);
      timeoutRef.current = undefined;
      void executeSave().catch(() => undefined);
    };
  }, [executeSave]);

  // The function identity stays stable (callers put it in handlers/deps); only `status` changes.
  return Object.assign(triggerSave, { status });
}
