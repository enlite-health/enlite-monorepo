/**
 * useServerSearch — testes unitários.
 *
 * Cobre:
 *   - termo não pesquisável: não chama o fetcher, volta a `idle`
 *   - resposta ok: options + term + status 'ok'
 *   - falha: options vazio + status 'error'
 *   - resposta de uma tecla antiga NÃO pisa na mais nova (guarda `latest`)
 */
import { describe, it, expect, vi } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import { useServerSearch } from '../useServerSearch';

const atLeast2 = (q: string): boolean => q.length >= 2;

function deferred<T>(): { promise: Promise<T>; resolve: (v: T) => void; reject: (e: Error) => void } {
  let resolve!: (v: T) => void;
  let reject!: (e: Error) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

describe('useServerSearch', () => {
  it('termo não pesquisável: não chama o fetcher e fica idle', () => {
    const fetcher = vi.fn().mockResolvedValue([]);
    const { result } = renderHook(() => useServerSearch<string>(fetcher, atLeast2));
    act(() => result.current.search(' a '));
    expect(fetcher).not.toHaveBeenCalled();
    expect(result.current.status).toBe('idle');
    expect(result.current.term).toBe('a');
  });

  it('resposta ok: guarda as opções e o termo respondido', async () => {
    const fetcher = vi.fn().mockResolvedValue(['x']);
    const { result } = renderHook(() => useServerSearch<string>(fetcher, atLeast2));
    act(() => result.current.search('ab'));
    expect(result.current.status).toBe('loading');
    await waitFor(() => expect(result.current.status).toBe('ok'));
    expect(fetcher).toHaveBeenCalledWith('ab');
    expect(result.current.options).toEqual(['x']);
    expect(result.current.term).toBe('ab');
  });

  it('falha do servidor: options vazio e status error', async () => {
    const fetcher = vi.fn().mockRejectedValue(new Error('500'));
    const { result } = renderHook(() => useServerSearch<string>(fetcher, atLeast2));
    act(() => result.current.search('ab'));
    await waitFor(() => expect(result.current.status).toBe('error'));
    expect(result.current.options).toEqual([]);
  });

  it('resposta de tecla antiga não sobrescreve a mais nova (ok e erro)', async () => {
    const first = deferred<string[]>();
    const second = deferred<string[]>();
    const fetcher = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const { result } = renderHook(() => useServerSearch<string>(fetcher, atLeast2));
    act(() => result.current.search('ab'));
    act(() => result.current.search('abc'));
    await act(async () => { second.resolve(['novo']); });
    await act(async () => { first.resolve(['velho']); });
    expect(result.current.options).toEqual(['novo']);
    expect(result.current.term).toBe('abc');
  });

  it('falha de tecla antiga também é descartada', async () => {
    const first = deferred<string[]>();
    const second = deferred<string[]>();
    const fetcher = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const { result } = renderHook(() => useServerSearch<string>(fetcher, atLeast2));
    act(() => result.current.search('ab'));
    act(() => result.current.search('abc'));
    await act(async () => { second.resolve(['novo']); });
    await act(async () => { first.reject(new Error('500')); });
    expect(result.current.status).toBe('ok');
    expect(result.current.options).toEqual(['novo']);
  });
});
