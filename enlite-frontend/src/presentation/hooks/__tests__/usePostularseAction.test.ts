import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import React from 'react';
import { usePostularseAction } from '../usePostularseAction';

// ---------------------------------------------------------------------------
// Module mocks
// ---------------------------------------------------------------------------

const mockNavigate = vi.fn();

vi.mock('react-router-dom', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-router-dom')>();
  return {
    ...actual,
    useNavigate: () => mockNavigate,
  };
});

vi.mock('@presentation/hooks/useAuth');
vi.mock('@infrastructure/http/WorkerApiService');

import { useAuth } from '@presentation/hooks/useAuth';
import { WorkerApiService } from '@infrastructure/http/WorkerApiService';

const mockUseAuth = vi.mocked(useAuth);
const mockTrackAcquisitionChannel = vi.mocked(WorkerApiService.trackAcquisitionChannel);

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const JOB_POSTING_ID = 'vacancy-123';

function wrapper({ children }: { children: React.ReactNode }) {
  return React.createElement(MemoryRouter, null, children);
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('usePostularseAction', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal('open', vi.fn());
    sessionStorage.clear();

    mockUseAuth.mockReturnValue({
      isAuthenticated: true,
      isLoading: false,
      user: null,
      login: vi.fn(),
      loginWithGoogle: vi.fn(),
      register: vi.fn(),
      sendPasswordReset: vi.fn(),
      logout: vi.fn(),
    });

  });

  afterEach(() => {
    sessionStorage.clear();
  });

  // -------------------------------------------------------------------------
  // 1. canApply false (vaga sem pré-screening)
  // -------------------------------------------------------------------------

  it('sets state to not_available when canApply is false', async () => {
    const { result } = renderHook(() => usePostularseAction(false), { wrapper });

    await act(async () => {
      await result.current.postularse();
    });

    expect(result.current.state).toBe('not_available');
    expect(mockNavigate).not.toHaveBeenCalled();
    expect(window.open).not.toHaveBeenCalled();
  });

  // -------------------------------------------------------------------------
  // 2. No jobPostingId → not_available (backend cannot be consulted)
  // -------------------------------------------------------------------------

  it('sets state to not_available when jobPostingId is null', async () => {
    const { result } = renderHook(() => usePostularseAction(true, null), { wrapper });

    await act(async () => {
      await result.current.postularse();
    });

    expect(result.current.state).toBe('not_available');
    expect(mockTrackAcquisitionChannel).not.toHaveBeenCalled();
    expect(window.open).not.toHaveBeenCalled();
  });

  it('sets state to not_available when jobPostingId is omitted (default)', async () => {
    const { result } = renderHook(() => usePostularseAction(true), { wrapper });

    await act(async () => {
      await result.current.postularse();
    });

    expect(result.current.state).toBe('not_available');
    expect(mockTrackAcquisitionChannel).not.toHaveBeenCalled();
    expect(window.open).not.toHaveBeenCalled();
  });

  // -------------------------------------------------------------------------
  // 3. Not authenticated
  // -------------------------------------------------------------------------

  describe('when worker is NOT authenticated', () => {
    beforeEach(() => {
      mockUseAuth.mockReturnValue({
        isAuthenticated: false,
        isLoading: false,
        user: null,
        login: vi.fn(),
        loginWithGoogle: vi.fn(),
        register: vi.fn(),
        sendPasswordReset: vi.fn(),
        logout: vi.fn(),
      });
    });

    it('sets state to unauthenticated', async () => {
      const { result } = renderHook(
        () => usePostularseAction(true, JOB_POSTING_ID),
        { wrapper },
      );

      await act(async () => {
        await result.current.postularse();
      });

      expect(result.current.state).toBe('unauthenticated');
      expect(mockTrackAcquisitionChannel).not.toHaveBeenCalled();
      expect(window.open).not.toHaveBeenCalled();
    });

    it('confirmRegister navigates to /register with returnUrl state', async () => {
      sessionStorage.setItem('enlite_vacancy_return_url', '/vacantes/caso1-2');
      const { result } = renderHook(
        () => usePostularseAction(true, JOB_POSTING_ID),
        { wrapper },
      );

      await act(async () => {
        await result.current.postularse();
      });

      act(() => {
        result.current.confirmRegister();
      });

      expect(mockNavigate).toHaveBeenCalledWith('/register', {
        state: { returnUrl: '/vacantes/caso1-2' },
      });
    });

    it('confirmRegister passes null returnUrl when sessionStorage is empty', async () => {
      const { result } = renderHook(
        () => usePostularseAction(true, JOB_POSTING_ID),
        { wrapper },
      );

      await act(async () => {
        await result.current.postularse();
      });

      act(() => {
        result.current.confirmRegister();
      });

      expect(mockNavigate).toHaveBeenCalledWith('/register', {
        state: { returnUrl: null },
      });
    });

    it('dismissModal resets state to idle', async () => {
      const { result } = renderHook(
        () => usePostularseAction(true, JOB_POSTING_ID),
        { wrapper },
      );

      await act(async () => {
        await result.current.postularse();
      });

      expect(result.current.state).toBe('unauthenticated');

      act(() => {
        result.current.dismissModal();
      });

      expect(result.current.state).toBe('idle');
    });
  });

  // -------------------------------------------------------------------------
  // Spec 118 DF-3 / CA-7: autenticado + vaga postulável → navega para o chat
  // -------------------------------------------------------------------------

  describe('spec 118 — Postularse abre o chat de pré-screening do app', () => {
    it('navega para /vacantes/<id>/prescreening, sem track-channel e sem abrir a Talentum', async () => {
      const { result } = renderHook(() => usePostularseAction(true, JOB_POSTING_ID), { wrapper });

      await act(async () => {
        await result.current.postularse();
      });

      expect(mockNavigate).toHaveBeenCalledTimes(1);
      expect(mockNavigate).toHaveBeenCalledWith(`/vacantes/${JOB_POSTING_ID}/prescreening`);
      expect(mockTrackAcquisitionChannel).not.toHaveBeenCalled();
      expect(window.open).not.toHaveBeenCalled();
      expect(result.current.state).toBe('idle');
    });
  });
});
