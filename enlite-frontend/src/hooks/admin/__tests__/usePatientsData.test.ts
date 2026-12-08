import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, waitFor, act } from '@testing-library/react';
import { usePatientsData } from '../usePatientsData';
import { AdminPatientsApiService } from '@infrastructure/http/AdminPatientsApiService';

vi.mock('@infrastructure/http/AdminPatientsApiService');

const MOCK_STATS = {
  total: 303,
  complete: 133,
  needsAttention: 170,
  createdToday: 0,
  createdYesterday: 0,
  createdLast7Days: 0,
};

const MOCK_PATIENT = {
  id: 'p1',
  firstName: 'Francisco',
  lastName: 'Alomon',
  documentType: 'DNI',
  documentNumber: '50076035',
  dependencyLevel: 'SEVERE',
  clinicalSpecialty: null,
  serviceType: ['AT'],
  needsAttention: false,
  attentionReasons: [],
};

describe('usePatientsData', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(AdminPatientsApiService, 'getPatientStats').mockResolvedValue(MOCK_STATS);
  });

  it('starts with isLoading=true and fetches patients on mount', async () => {
    const mockResult = { data: [MOCK_PATIENT], total: 1 };
    vi.spyOn(AdminPatientsApiService, 'listPatients').mockResolvedValue(mockResult);

    const { result } = renderHook(() => usePatientsData());

    expect(result.current.isLoading).toBe(true);

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    expect(result.current.patients).toEqual([MOCK_PATIENT]);
    expect(result.current.total).toBe(1);
    expect(result.current.stats).toEqual(MOCK_STATS);
    expect(result.current.error).toBeNull();
  });

  it('repassa exclude_discharged para a lista E para os cards (mesmo contador); sem ele, o stats vai sem parâmetro', async () => {
    const list = vi.spyOn(AdminPatientsApiService, 'listPatients').mockResolvedValue({ data: [], total: 0 });
    const stats = vi.spyOn(AdminPatientsApiService, 'getPatientStats');

    const { result, rerender } = renderHook(({ f }) => usePatientsData(f), {
      initialProps: { f: { exclude_discharged: 'true' } as { exclude_discharged?: string } },
    });
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(list).toHaveBeenLastCalledWith({ exclude_discharged: 'true' });
    expect(stats).toHaveBeenLastCalledWith({ exclude_discharged: 'true' });

    rerender({ f: {} });
    await waitFor(() => expect(stats).toHaveBeenCalledTimes(2));
    expect(stats).toHaveBeenLastCalledWith({ exclude_discharged: undefined });
  });

  it('sets error when list API call fails', async () => {
    const errorMessage = 'Network error';
    vi.spyOn(AdminPatientsApiService, 'listPatients').mockRejectedValue(new Error(errorMessage));

    const { result } = renderHook(() => usePatientsData());

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    expect(result.current.error).toBe(errorMessage);
    expect(result.current.patients).toEqual([]);
    expect(result.current.total).toBe(0);
  });

  it('uses STATS_FALLBACK when stats API call fails', async () => {
    vi.spyOn(AdminPatientsApiService, 'listPatients').mockResolvedValue({ data: [], total: 0 });
    vi.spyOn(AdminPatientsApiService, 'getPatientStats').mockRejectedValue(new Error('Stats error'));

    const { result } = renderHook(() => usePatientsData());

    await waitFor(() => expect(result.current.isLoading).toBe(false));

    expect(result.current.stats).toEqual({
      total: 0,
      complete: 0,
      needsAttention: 0,
      createdToday: 0,
      createdYesterday: 0,
      createdLast7Days: 0,
    });
    expect(result.current.error).toBeNull();
  });

  it('returns empty array when API returns empty data', async () => {
    vi.spyOn(AdminPatientsApiService, 'listPatients').mockResolvedValue({ data: [], total: 0 });

    const { result } = renderHook(() => usePatientsData());

    await waitFor(() => expect(result.current.isLoading).toBe(false));

    expect(result.current.patients).toEqual([]);
    expect(result.current.total).toBe(0);
  });

  it('passes search filter to listPatients', async () => {
    const listSpy = vi.spyOn(AdminPatientsApiService, 'listPatients').mockResolvedValue({ data: [], total: 0 });

    renderHook(() => usePatientsData({ search: 'Francisco' }));

    await waitFor(() => {
      expect(listSpy).toHaveBeenCalledWith({ search: 'Francisco' });
    });
  });

  it('passes needs_attention filter to listPatients', async () => {
    const listSpy = vi.spyOn(AdminPatientsApiService, 'listPatients').mockResolvedValue({ data: [], total: 0 });

    renderHook(() => usePatientsData({ needs_attention: 'true' }));

    await waitFor(() => {
      expect(listSpy).toHaveBeenCalledWith({ needs_attention: 'true' });
    });
  });

  it('passes clinical_specialty filter to listPatients', async () => {
    const listSpy = vi.spyOn(AdminPatientsApiService, 'listPatients').mockResolvedValue({ data: [], total: 0 });

    renderHook(() => usePatientsData({ clinical_specialty: 'ASD' }));

    await waitFor(() => {
      expect(listSpy).toHaveBeenCalledWith({ clinical_specialty: 'ASD' });
    });
  });

  it('passes dependency_level filter to listPatients', async () => {
    const listSpy = vi.spyOn(AdminPatientsApiService, 'listPatients').mockResolvedValue({ data: [], total: 0 });

    renderHook(() => usePatientsData({ dependency_level: 'SEVERE' }));

    await waitFor(() => {
      expect(listSpy).toHaveBeenCalledWith({ dependency_level: 'SEVERE' });
    });
  });

  it('passes limit and offset filters to listPatients', async () => {
    const listSpy = vi.spyOn(AdminPatientsApiService, 'listPatients').mockResolvedValue({ data: [], total: 0 });

    renderHook(() => usePatientsData({ limit: '10', offset: '20' }));

    await waitFor(() => {
      expect(listSpy).toHaveBeenCalledWith({ limit: '10', offset: '20' });
    });
  });

  it('refetches when dependency_level filter changes', async () => {
    const listSpy = vi.spyOn(AdminPatientsApiService, 'listPatients').mockResolvedValue({ data: [], total: 0 });

    const { rerender } = renderHook(
      ({ filters }) => usePatientsData(filters),
      { initialProps: { filters: { dependency_level: 'SEVERE' } } },
    );

    await waitFor(() => expect(listSpy).toHaveBeenCalledWith({ dependency_level: 'SEVERE' }));

    rerender({ filters: { dependency_level: 'MILD' } });

    await waitFor(() => expect(listSpy).toHaveBeenCalledWith({ dependency_level: 'MILD' }));
  });

  it('exposes refetch function that triggers a new fetch', async () => {
    const listSpy = vi.spyOn(AdminPatientsApiService, 'listPatients').mockResolvedValue({ data: [], total: 0 });

    const { result } = renderHook(() => usePatientsData());

    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(listSpy).toHaveBeenCalledTimes(1);

    result.current.refetch();

    await waitFor(() => expect(listSpy).toHaveBeenCalledTimes(2));
  });

  it('resposta velha NÃO sobrescreve a nova (filtros rápidos: 1ª resolve depois da 2ª)', async () => {
    const velha = { data: [{ ...MOCK_PATIENT, id: 'velha' }], total: 1 };
    const nova = { data: [{ ...MOCK_PATIENT, id: 'nova' }], total: 1 };
    let resolveVelha!: (v: typeof velha) => void;
    const listSpy = vi
      .spyOn(AdminPatientsApiService, 'listPatients')
      .mockImplementationOnce(() => new Promise((r) => { resolveVelha = r; }))
      .mockResolvedValueOnce(nova);

    const { result, rerender } = renderHook(
      ({ filters }) => usePatientsData(filters),
      { initialProps: { filters: { case_number: '63' } } },
    );
    rerender({ filters: { case_number: '635' } });

    await waitFor(() => expect(result.current.patients).toEqual(nova.data));
    expect(listSpy).toHaveBeenCalledTimes(2);

    // a 1ª resposta chega por último: não pode derrubar a 2ª
    await act(async () => { resolveVelha(velha); });

    expect(result.current.patients).toEqual(nova.data);
    expect(result.current.isLoading).toBe(false);
  });

  describe('aviso de baja (lista vazia + filtro + baja escondida)', () => {
    const COM_FILTRO = { case_number: '635', exclude_discharged: 'true', limit: '20', offset: '0' };

    it('vazia + filtro + exclude_discharged: UMA consulta extra sem exclude_discharged (limit=1) e expõe o total', async () => {
      const listSpy = vi.spyOn(AdminPatientsApiService, 'listPatients')
        .mockResolvedValueOnce({ data: [], total: 0 })
        .mockResolvedValueOnce({ data: [MOCK_PATIENT], total: 1 });

      const { result } = renderHook(() => usePatientsData(COM_FILTRO));
      await waitFor(() => expect(result.current.isLoading).toBe(false));

      expect(listSpy).toHaveBeenCalledTimes(2);
      expect(listSpy).toHaveBeenNthCalledWith(2, { case_number: '635', limit: '1', offset: '0' });
      expect(result.current.dischargedMatches).toBe(1);
    });

    it('extra total=0: dischargedMatches=0 (só o vazio normal)', async () => {
      vi.spyOn(AdminPatientsApiService, 'listPatients').mockResolvedValue({ data: [], total: 0 });
      const { result } = renderHook(() => usePatientsData(COM_FILTRO));
      await waitFor(() => expect(result.current.isLoading).toBe(false));
      expect(result.current.dischargedMatches).toBe(0);
    });

    it('sem filtro ativo: nenhuma consulta extra', async () => {
      const listSpy = vi.spyOn(AdminPatientsApiService, 'listPatients').mockResolvedValue({ data: [], total: 0 });
      const { result } = renderHook(() => usePatientsData({ exclude_discharged: 'true', limit: '20', offset: '0' }));
      await waitFor(() => expect(result.current.isLoading).toBe(false));
      expect(listSpy).toHaveBeenCalledTimes(1);
      expect(result.current.dischargedMatches).toBe(0);
    });

    it('página alta vazia (offset 20): nenhuma consulta extra — total 0 ali é "passou do fim", não "não existe"', async () => {
      const listSpy = vi.spyOn(AdminPatientsApiService, 'listPatients').mockResolvedValue({ data: [], total: 0 });
      const { result } = renderHook(() => usePatientsData({ ...COM_FILTRO, offset: '20' }));
      await waitFor(() => expect(result.current.isLoading).toBe(false));
      expect(listSpy).toHaveBeenCalledTimes(1);
      expect(result.current.dischargedMatches).toBe(0);
    });

    it('baja já visível (sem exclude_discharged): nenhuma consulta extra', async () => {
      const listSpy = vi.spyOn(AdminPatientsApiService, 'listPatients').mockResolvedValue({ data: [], total: 0 });
      const { result } = renderHook(() => usePatientsData({ case_number: '635', include_deactivated: 'true' }));
      await waitFor(() => expect(result.current.isLoading).toBe(false));
      expect(listSpy).toHaveBeenCalledTimes(1);
    });

    it('lista com resultado: nenhuma consulta extra', async () => {
      const listSpy = vi.spyOn(AdminPatientsApiService, 'listPatients').mockResolvedValue({ data: [MOCK_PATIENT], total: 1 });
      const { result } = renderHook(() => usePatientsData(COM_FILTRO));
      await waitFor(() => expect(result.current.isLoading).toBe(false));
      expect(listSpy).toHaveBeenCalledTimes(1);
    });

    it('consulta extra falha: segue com o vazio normal, sem erro', async () => {
      vi.spyOn(AdminPatientsApiService, 'listPatients')
        .mockResolvedValueOnce({ data: [], total: 0 })
        .mockRejectedValueOnce(new Error('boom'));
      const { result } = renderHook(() => usePatientsData(COM_FILTRO));
      await waitFor(() => expect(result.current.isLoading).toBe(false));
      expect(result.current.error).toBeNull();
      expect(result.current.dischargedMatches).toBe(0);
    });

    it('proteção contra resposta velha: a consulta extra de um filtro antigo não sobrescreve o estado do novo', async () => {
      let resolveExtraVelha!: (v: { data: any[]; total: number }) => void;
      vi.spyOn(AdminPatientsApiService, 'listPatients')
        .mockResolvedValueOnce({ data: [], total: 0 }) // filtro 1: lista
        .mockImplementationOnce(() => new Promise((r) => { resolveExtraVelha = r; })) // filtro 1: extra (pendente)
        .mockResolvedValueOnce({ data: [MOCK_PATIENT], total: 1 }); // filtro 2: lista com resultado

      const { result, rerender } = renderHook(
        ({ f }) => usePatientsData(f),
        { initialProps: { f: COM_FILTRO } },
      );
      await waitFor(() => expect(resolveExtraVelha).toBeDefined());
      rerender({ f: { ...COM_FILTRO, case_number: '63' } });
      await waitFor(() => expect(result.current.patients).toEqual([MOCK_PATIENT]));

      await act(async () => { resolveExtraVelha({ data: [MOCK_PATIENT], total: 7 }); });

      expect(result.current.dischargedMatches).toBe(0);
      expect(result.current.patients).toEqual([MOCK_PATIENT]);
    });
  });
});
