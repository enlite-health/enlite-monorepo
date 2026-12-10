import { useEffect, useState } from 'react';
import { PublicApiService } from '@infrastructure/http/PublicApiService';

/** Título da vaga pelo id (uma consulta por id); `null` enquanto carrega e em qualquer erro. */
export function useVacancyTitle(jobPostingId: string | null): string | null {
  const [state, setState] = useState<{ id: string | null; title: string | null }>({ id: null, title: null });

  useEffect(() => {
    if (!jobPostingId) return;
    let alive = true;
    PublicApiService.getVacancy(jobPostingId).then(
      (v) => { if (alive) setState({ id: jobPostingId, title: v.title }); },
      () => { if (alive) setState({ id: jobPostingId, title: null }); },
    );
    return () => { alive = false; };
  }, [jobPostingId]);

  return state.id === jobPostingId ? state.title : null;
}
