import { useState, useEffect, useCallback } from 'react';
import { AdminPatientsApiService, PatientStats } from '@infrastructure/http/AdminPatientsApiService';

export interface UsePatientsDataFilters {
  search?: string;
  needs_attention?: string;
  attention_reason?: string;
  clinical_specialty?: string;
  dependency_level?: string;
  case_number?: string;
  country?: string;
  /** Checkbox "Mostrar desactivados" (D-2026-09-28) — mesmo shape de `PatientListFilters`. */
  include_deactivated?: string;
  /** Lista sem baja — vale para a lista E para os cards (mesmo contador do backend). */
  exclude_discharged?: string;
  limit?: string;
  offset?: string;
}

const STATS_FALLBACK: PatientStats = {
  total: 0,
  complete: 0,
  needsAttention: 0,
  createdToday: 0,
  createdYesterday: 0,
  createdLast7Days: 0,
};

export function usePatientsData(filters?: UsePatientsDataFilters) {
  const [patients, setPatients] = useState<any[]>([]);
  const [total, setTotal] = useState(0);
  const [stats, setStats] = useState<PatientStats | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);

  const refetch = useCallback(() => setRefreshKey((k) => k + 1), []);

  useEffect(() => {
    // Resposta velha não pode sobrescrever a nova: o cleanup do efeito marca esta
    // execução como obsoleta quando os filtros mudam antes da resposta chegar.
    let cancelled = false;

    async function fetchData(): Promise<void> {
      try {
        setIsLoading(true);
        setError(null);

        const [patientsResult, statsResult] = await Promise.all([
          AdminPatientsApiService.listPatients(filters),
          AdminPatientsApiService.getPatientStats({ exclude_discharged: filters?.exclude_discharged }).catch(() => STATS_FALLBACK),
        ]);

        if (cancelled) return;
        setPatients(patientsResult.data ?? []);
        setTotal(patientsResult.total ?? 0);
        setStats(statsResult);
      } catch (err: any) {
        if (cancelled) return;
        setError(err.message || 'Failed to fetch patients');
      } finally {
        if (!cancelled) setIsLoading(false);
      }
    }

    fetchData();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    filters?.search,
    filters?.needs_attention,
    filters?.attention_reason,
    filters?.clinical_specialty,
    filters?.dependency_level,
    filters?.case_number,
    filters?.country,
    filters?.include_deactivated,
    filters?.exclude_discharged,
    filters?.limit,
    filters?.offset,
    refreshKey,
  ]);

  return { patients, total, stats, isLoading, error, refetch };
}
