import type { TFunction } from 'i18next';

/**
 * Text for an autosave failure toast.
 *
 * `fetch` rejects with a bare `TypeError` ("Failed to fetch", "Load failed", ...) when there is no
 * network; showing that raw English text told the worker nothing, and the value was lost with it.
 * Network failure -> `profile.saveOffline` (the hook re-sends on `online`). Anything else keeps
 * the message the tab already showed, or the tab's own fallback key.
 */
export function resolveAutosaveError(error: unknown, t: TFunction, fallbackKey: string): string {
  if (error instanceof TypeError) return t('profile.saveOffline');
  return error instanceof Error ? error.message : t(fallbackKey);
}
