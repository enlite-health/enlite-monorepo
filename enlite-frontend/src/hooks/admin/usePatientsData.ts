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

// Filtros que o usuário digita/escolhe (não conta paginação nem o checkbox de baja).
const ACTIVE_FILTER_KEYS = [
  'search',
  'needs_attention',
  'attention_reason',
  'clinical_specialty',
  'dependency_level',
  'case_number',
  'country',
] as const;

const hasActiveFilter = (f?: UsePatientsDataFilters): boolean =>
  !!f && ACTIVE_FILTER_KEYS.some((k) => !!f[k]);

export function usePatientsData(filters?: UsePatientsDataFilters) {
  const [patients, setPatients] = useState<any[]>([]);
  const [total, setTotal] = useState(0);
  /** Pacientes em baja que casariam com o filtro atual (só consultado quando a lista vem vazia). */
  const [dischargedMatches, setDischargedMatches] = useState(0);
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

        // Lista vazia com filtro e baja escondida: o paciente pode existir em baja. Uma consulta
        // extra (limit=1, só o total) evita o "no se encontraron" que esconde isso do usuário.
        // Só na 1ª página: o backend devolve total 0 também quando a página passa do fim, e a
        // consulta extra (offset 0) contaria pacientes ATIVOS como se estivessem em baja.
        let discharged = 0;
        if (
          (patientsResult.total ?? 0) === 0 &&
          filters?.exclude_discharged === 'true' &&
          (!filters.offset || filters.offset === '0') &&
          hasActiveFilter(filters)
        ) {
          const { exclude_discharged: _omit, ...semBaja } = filters;
          discharged = await AdminPatientsApiService
            .listPatients({ ...semBaja, limit: '1', offset: '0' })
            .then((r) => r.total ?? 0)
            .catch(() => 0);
          if (cancelled) return;
        }

        setDischargedMatches(discharged);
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

  return { patients, total, dischargedMatches, stats, isLoading, error, refetch };
}
