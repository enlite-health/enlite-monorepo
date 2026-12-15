import { useState, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '@presentation/hooks/useAuth';

const SESSION_KEY_RETURN_URL = 'enlite_vacancy_return_url';

type PostularseState =
  | 'idle'
  | 'loading'
  | 'unauthenticated'
  | 'incomplete'
  | 'ready'
  | 'not_available'
  | 'error';

/**
 * Missing fields as a plain string[] of snake_case tokens returned by the
 * backend 403 WORKER_NOT_ELIGIBLE response. The backend is the sole source of
 * truth — no client-side recalculation.
 */
export type MissingFields = string[];

export interface UsePostularseActionResult {
  state: PostularseState;
  missingFields: MissingFields | null;
  postularse: () => Promise<void>;
  dismissModal: () => void;
  confirmRegister: () => void;
}

export function usePostularseAction(
  /**
   * Spec 067 FR-15: a vaga é postulável (`can_apply` das rotas públicas).
   */
  canApply: boolean,
  jobPostingId: string | null = null,
): UsePostularseActionResult {
  const { isAuthenticated } = useAuth();
  const navigate = useNavigate();
  const [state, setState] = useState<PostularseState>('idle');
  const [missingFields, setMissingFields] = useState<MissingFields | null>(null);

  const postularse = useCallback(async () => {
    if (!canApply) {
      setState('not_available');
      return;
    }

    if (!isAuthenticated) {
      setState('unauthenticated');
      return;
    }

    if (!jobPostingId) {
      // No jobPostingId → backend cannot be consulted; conservative path.
      setState('not_available');
      return;
    }

    // Spec 118 DF-3: um fluxo só — o chat de pré-screening do app. Sem track-channel e sem abrir a Talentum.
    navigate(`/vacantes/${jobPostingId}/prescreening`);
  }, [canApply, isAuthenticated, jobPostingId, navigate]);

  const dismissModal = useCallback(() => {
    setState('idle');
    setMissingFields(null);
  }, []);

  const confirmRegister = useCallback(() => {
    const returnUrl = sessionStorage.getItem(SESSION_KEY_RETURN_URL);
    navigate('/register', { state: { returnUrl } });
  }, [navigate]);

  return { state, missingFields, postularse, dismissModal, confirmRegister };
}
