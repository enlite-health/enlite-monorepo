import { useEffect, useRef, useState } from 'react';
import { ApiError } from '@infrastructure/http/ApiError';
import {
  AdminShiftChangeRequestsApiService,
  type ShiftChangeAnswer,
  type ShiftChangeFilter,
  type ShiftChangeQueueItem,
  type ShiftChangeQueuePage,
} from '@infrastructure/http/AdminShiftChangeRequestsApiService';

type LoadStatus = 'loading' | 'ready' | 'error' | 'forbidden';

const NOTHING_READ: ShiftChangeQueuePage = { country: '', countries: [], items: [], nextCursor: null };

/** Refusals that mean the queue on screen is old: the dialog closes and the page says why. */
const STALE_CODES = ['shift_change_request_lapsed', 'shift_change_already_decided', 'NOT_FOUND'];
const DIALOG_CODES = ['CHECK_IN_ALREADY_REGISTERED', 'REASON_INVALID'];

const failedStatus = (err: unknown): LoadStatus => (err instanceof ApiError && err.status === 403 ? 'forbidden' : 'error');

export interface ShiftChangeNotice {
  tone: 'alert' | 'status';
  key: string;
}

/** The queue and its two answers. After any answer, accepted or refused, the queue is read again: no row changes only in memory. */
export function useShiftChangeRequests(enabled: boolean) {
  const [filter, setFilter] = useState<ShiftChangeFilter>('open');
  const [country, setCountry] = useState('');
  const [page, setPage] = useState(NOTHING_READ);
  const [status, setStatus] = useState<LoadStatus>('loading');
  const [version, setVersion] = useState(0);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<ShiftChangeNotice | null>(null);
  const [releasing, setReleasing] = useState<ShiftChangeQueueItem | null>(null);
  const [releaseErrorKey, setReleaseErrorKey] = useState<string | null>(null);
  /** Which read is current: a late reply of another filter must not land on this one. */
  const reading = useRef(0);

  useEffect(() => {
    if (!enabled) return;
    const mine = ++reading.current;
    setStatus('loading');
    setPage((p) => ({ ...p, items: [], nextCursor: null }));
    AdminShiftChangeRequestsApiService.getQueue({ filter, country: country || undefined })
      .then((next) => {
        if (mine !== reading.current) return;
        setPage(next);
        setStatus('ready');
      })
      .catch((err) => mine === reading.current && setStatus(failedStatus(err)));
    return () => {
      reading.current += 1;
    };
  }, [enabled, filter, country, version]);

  const loadMore = async (): Promise<void> => {
    if (!page.nextCursor) return;
    const mine = reading.current;
    setBusy(true);
    try {
      const next = await AdminShiftChangeRequestsApiService.getQueue({ filter, country: country || undefined, cursor: page.nextCursor });
      if (mine !== reading.current) return;
      setPage((p) => ({ ...next, items: [...p.items, ...next.items] }));
      setStatus('ready');
    } catch (err) {
      if (mine === reading.current) setStatus(failedStatus(err));
    } finally {
      setBusy(false);
    }
  };

  const answer = async (send: () => Promise<ShiftChangeAnswer>, showError: (key: string) => void): Promise<void> => {
    setBusy(true);
    setNotice(null);
    setReleaseErrorKey(null);
    try {
      const { presenceUnverified } = await send();
      setReleasing(null);
      if (presenceUnverified) setNotice({ tone: 'status', key: 'presenceUnverified' });
    } catch (err) {
      const code = err instanceof ApiError ? err.code ?? '' : '';
      if (STALE_CODES.includes(code)) {
        setReleasing(null);
        setNotice({ tone: 'alert', key: `errors.${code}` });
      } else {
        showError(`errors.${DIALOG_CODES.includes(code) ? code : 'generic'}`);
      }
    } finally {
      setBusy(false);
      setVersion((v) => v + 1);
    }
  };

  return {
    ...page, filter, setFilter, country, setCountry, status, busy, loadMore, notice, releasing, releaseErrorKey,
    startRelease: (item: ShiftChangeQueueItem | null): void => {
      setReleaseErrorKey(null);
      setReleasing(item);
    },
    decline: (id: string) => answer(() => AdminShiftChangeRequestsApiService.decline(id), (key) => setNotice({ tone: 'alert', key })),
    release: (id: string, reasonCode: string) => answer(() => AdminShiftChangeRequestsApiService.release(id, reasonCode), setReleaseErrorKey),
  };
}
