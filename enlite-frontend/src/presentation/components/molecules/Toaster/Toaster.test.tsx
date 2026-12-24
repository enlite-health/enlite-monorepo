import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import { MemoryRouter, useNavigate } from 'react-router-dom';
import { Toaster } from './Toaster';
import { useToastStore } from '@presentation/stores/toastStore';

let navigateTo: (path: string) => void = () => undefined;

function NavigationProbe(): null {
  const navigate = useNavigate();
  navigateTo = navigate;
  return null;
}

function renderToaster(): void {
  render(
    <MemoryRouter initialEntries={['/profile']}>
      <NavigationProbe />
      <Toaster />
    </MemoryRouter>,
  );
}

describe('Toaster (spec 131: F01 toast de erro de 8 s · F20 toast velho na home)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    useToastStore.setState({ toasts: [] });
  });

  afterEach(() => {
    vi.useRealTimers();
    useToastStore.setState({ toasts: [] });
  });

  it('F01: o toast de erro continua visível aos 7,9 s e some depois dos 8 s', () => {
    renderToaster();
    act(() => useToastStore.getState().showToast('No pudimos guardar', 'error'));
    expect(screen.getByTestId('toast-error')).toBeTruthy();

    act(() => {
      vi.advanceTimersByTime(7900);
    });
    expect(screen.queryByTestId('toast-error')).not.toBeNull();

    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(screen.queryByTestId('toast-error')).toBeNull();
  });

  it('F20: o toast de sucesso de gravação some ao trocar de rota', () => {
    renderToaster();
    act(() => useToastStore.getState().showToast('Guardado con éxito', 'success'));
    expect(screen.getByTestId('toast-success')).toBeTruthy();

    act(() => navigateTo('/'));
    expect(screen.queryByTestId('toast-success')).toBeNull();
  });
});
