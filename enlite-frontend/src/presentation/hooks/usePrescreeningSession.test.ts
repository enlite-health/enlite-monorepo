import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import { usePrescreeningSession } from './usePrescreeningSession';
import { neutralView } from '../../test/prescreeningFixtures';
import { PrescreeningError, type PrescreeningSessionView } from '@domain/entities/PrescreeningSession';
import { NOTICE_TEXT_KEY } from '@domain/value-objects/prescreeningNotice';

const start = vi.fn();
const submitAnswer = vi.fn();
const acceptNotice = vi.fn();
vi.mock('@infrastructure/http/PrescreeningApiService', () => ({
  PrescreeningApiService: {
    startSession: (...a: unknown[]) => start(...a),
    submitAnswer: (...a: unknown[]) => submitAnswer(...a),
    acceptNotice: (...a: unknown[]) => acceptNotice(...a),
  },
}));

const view = (o: Partial<PrescreeningSessionView> = {}): PrescreeningSessionView =>
  neutralView({ nextQuestion: { id: 'q1', position: 1, text: 'Pergunta inventada' }, ...o });
const done = () => view({ state: 'COMPLETED', answered: 3, nextQuestion: null });

async function open(...args: [string?]) {
  const id = args.length ? args[0] : 'j1';
  const h = renderHook(() => usePrescreeningSession(id));
  if (id) await waitFor(() => expect(h.result.current.view.kind).not.toBe('loading'));
  return h;
}

describe('usePrescreeningSession', () => {
  beforeEach(() => { start.mockReset(); submitAnswer.mockReset(); acceptNotice.mockReset(); });

  it('abre: sessão IN_PROGRESS e pergunta → view question com current e total', async () => {
    start.mockResolvedValue(view());
    const { result } = await open();
    expect(start).toHaveBeenCalledWith('j1', undefined);
    expect(result.current.view).toMatchObject({ kind: 'question', current: 1, total: 3, question: { id: 'q1' } });
  });

  it('retomada: 2 respondidas → current = 3 e a pergunta é a 3ª', async () => {
    start.mockResolvedValue(view({ answered: 2, nextQuestion: { id: 'q3', position: 3, text: 't' } }));
    const { result } = await open();
    expect(result.current.view).toMatchObject({ kind: 'question', current: 3, question: { id: 'q3', position: 3 } });
  });

  it('POST devolve COMPLETED → view completed COM a sessão (o chat continua na tela), sem pergunta', async () => {
    start.mockResolvedValue(done());
    expect((await open()).result.current.view).toEqual({ kind: 'completed', session: done() });
  });

  it('403 com missingFields → view incomplete com a lista', async () => {
    start.mockRejectedValue(new PrescreeningError('WORKER_NOT_ELIGIBLE', 403, { missingFields: ['a'] }));
    expect((await open()).result.current.view).toEqual({ kind: 'incomplete', missingFields: ['a'] });
  });

  it('409 SESSION_IN_PROGRESS → view otherOpen com os 4 campos', async () => {
    const o = { sessionId: 's9', jobPostingId: 'j9', answered: 1, total: 4 };
    start.mockRejectedValue(new PrescreeningError('SESSION_IN_PROGRESS', 409, { openElsewhere: o }));
    expect((await open()).result.current.view).toEqual({ kind: 'otherOpen', open: o });
  });

  it('409 VACANCY_CLOSED na abertura → view unavailable', async () => {
    start.mockRejectedValue(new PrescreeningError('VACANCY_CLOSED', 409));
    expect((await open()).result.current.view).toEqual({ kind: 'unavailable' });
  });

  it('503 na abertura → view error', async () => {
    start.mockRejectedValue(new PrescreeningError('UPSTREAM_UNAVAILABLE', 503));
    expect((await open()).result.current.view).toEqual({ kind: 'error' });
  });

  it('sem jobPostingId: não chama o serviço e fica em loading', async () => {
    const { result } = await open(undefined);
    expect(start).not.toHaveBeenCalled();
    expect(result.current.view).toEqual({ kind: 'loading' });
  });

  it('submit aceito: devolve true e a view traz a próxima pergunta', async () => {
    start.mockResolvedValue(view());
    submitAnswer.mockResolvedValue(view({ answered: 1, nextQuestion: { id: 'q2', position: 2, text: 't' } }));
    const { result } = await open();
    let ok = false;
    await act(async () => { ok = await result.current.submit('resposta inventada'); });
    expect(ok).toBe(true);
    expect(submitAnswer).toHaveBeenCalledWith('s1', 'q1', 'resposta inventada', 'es');
    expect(result.current.view).toMatchObject({ kind: 'question', current: 2 });
  });

  it('submit da última pergunta: view completed com a sessão', async () => {
    start.mockResolvedValue(view({ answered: 2 }));
    submitAnswer.mockResolvedValue(done());
    const { result } = await open();
    await act(async () => { await result.current.submit('x'); });
    expect(result.current.view).toEqual({ kind: 'completed', session: done() });
  });

  it('submit 503: devolve false, sendError UPSTREAM_UNAVAILABLE e a view continua na mesma pergunta', async () => {
    start.mockResolvedValue(view());
    submitAnswer.mockRejectedValue(new PrescreeningError('UPSTREAM_UNAVAILABLE', 503));
    const { result } = await open();
    let ok = true;
    await act(async () => { ok = await result.current.submit('x'); });
    expect(ok).toBe(false);
    expect(result.current.sendError).toBe('UPSTREAM_UNAVAILABLE');
    expect(result.current.view).toMatchObject({ kind: 'question', current: 1 });
  });

  it('submit 409 VACANCY_CLOSED: view paused', async () => {
    start.mockResolvedValue(view());
    submitAnswer.mockRejectedValue(new PrescreeningError('VACANCY_CLOSED', 409));
    const { result } = await open();
    let ok = true;
    await act(async () => { ok = await result.current.submit('x'); });
    expect(ok).toBe(false);
    expect(result.current.view).toEqual({ kind: 'paused' });
  });

  it('start({withdrawSessionId}) manda o id da A e abre a nova', async () => {
    start.mockRejectedValueOnce(new PrescreeningError('SESSION_IN_PROGRESS', 409, { openElsewhere: { sessionId: 'sA', jobPostingId: 'jA', answered: 1, total: 2 } }));
    const { result } = await open();
    start.mockResolvedValueOnce(view({ sessionId: 'sB' }));
    await act(async () => { await result.current.start({ withdrawSessionId: 'sA' }); });
    expect(start).toHaveBeenLastCalledWith('j1', 'sA');
    expect(result.current.view).toMatchObject({ kind: 'question' });
  });

  it('start({withdrawSessionId}) com 409 VACANCY_CLOSED: view unavailable e 0 chamada a mais', async () => {
    start.mockRejectedValueOnce(new PrescreeningError('SESSION_IN_PROGRESS', 409, { openElsewhere: { sessionId: 'sA', jobPostingId: 'jA', answered: 1, total: 2 } }));
    const { result } = await open();
    start.mockRejectedValueOnce(new PrescreeningError('VACANCY_CLOSED', 409));
    await act(async () => { await result.current.start({ withdrawSessionId: 'sA' }); });
    expect(result.current.view).toEqual({ kind: 'unavailable' });
    expect(start).toHaveBeenCalledTimes(2);
    expect(submitAnswer).not.toHaveBeenCalled();
  });

  it('sessão EXPIRED → view ended com reason EXPIRED', async () => {
    start.mockResolvedValue(view({ state: 'EXPIRED', nextQuestion: null }));
    expect((await open()).result.current.view).toEqual({ kind: 'ended', reason: 'EXPIRED' });
  });

  it('duplo clique no submit: a 2ª chamada é ignorada e o serviço recebe 1', async () => {
    start.mockResolvedValue(view());
    let release: (v: PrescreeningSessionView) => void = () => {};
    submitAnswer.mockReturnValue(new Promise<PrescreeningSessionView>((r) => { release = r; }));
    const { result } = await open();
    let a: Promise<boolean> = Promise.resolve(false);
    let second = true;
    await act(async () => {
      a = result.current.submit('x');
      second = await result.current.submit('x');
    });
    expect(second).toBe(false);
    await act(async () => { release(view({ answered: 1 })); await a; });
    expect(submitAnswer).toHaveBeenCalledTimes(1);
  });

  it('question e current usam activeQuestion quando a reabertura está pendente (ativa = P1, answered 2, total 3: current 1, não 3)', async () => {
    const p1 = { id: 'q1', position: 1, text: 'Pergunta inventada' };
    start.mockResolvedValue(view({ answered: 2, activeQuestion: p1, nextQuestion: { id: 'q3', position: 3, text: 't' } }));
    const { result } = await open();
    expect(result.current.view).toMatchObject({ kind: 'question', current: 1, total: 3, question: { id: 'q1' } });
  });

  it('a mensagem leva o idioma da interface (locale), e muda junto com ele', async () => {
    start.mockResolvedValue(view());
    submitAnswer.mockResolvedValue(view({ answered: 1 }));
    const h = renderHook(({ lng }: { lng: 'es' | 'pt-BR' }) => usePrescreeningSession('j1', lng), { initialProps: { lng: 'pt-BR' } });
    await waitFor(() => expect(h.result.current.view.kind).toBe('question'));
    await act(async () => { await h.result.current.submit('um'); });
    expect(submitAnswer).toHaveBeenLastCalledWith('s1', 'q1', 'um', 'pt-BR');
    h.rerender({ lng: 'es' });
    await act(async () => { await h.result.current.submit('dos'); });
    expect(submitAnswer).toHaveBeenLastCalledWith('s1', 'q1', 'dos', 'es');
  });

  it('submit de desvio devolve true e a vista traz o turno novo', async () => {
    start.mockResolvedValue(view());
    const turn = { seq: 1, intent: 'OFF_TOPIC' as const, question: { id: 'q1', position: 1, text: 'Pergunta inventada' }, target: null, answerText: null, at: '2026-12-10T15:00:00.000Z' };
    submitAnswer.mockResolvedValue(view({ intent: 'OFF_TOPIC', turnSeq: 1, history: [turn], speech: 'Fala inventada.' }));
    const { result } = await open();
    let ok = false;
    await act(async () => { ok = await result.current.submit('texto de desvio inventado'); });
    expect(ok).toBe(true);
    expect(result.current.view).toMatchObject({ kind: 'question', current: 1, session: { history: [{ seq: 1, intent: 'OFF_TOPIC' }] } });
  });

  describe('aviso com aceite (T615)', () => {
    const gated = (o: Partial<PrescreeningSessionView> = {}) =>
      view({ noticeRequired: true, noticeVersion: 'aviso-1', nextQuestion: null, activeQuestion: null, ...o });

    it('noticeRequired com versão conhecida → fase notice com a versão da view, sem pergunta', async () => {
      start.mockResolvedValue(gated());
      expect((await open()).result.current.view).toEqual({ kind: 'notice', session: gated(), version: 'aviso-1' });
    });

    it('os terminais vencem o aviso: COMPLETED/EXPIRED/CANCELLED com noticeRequired não mostram o aviso', async () => {
      start.mockResolvedValueOnce(gated({ state: 'COMPLETED' }));
      expect((await open()).result.current.view.kind).toBe('completed');
      start.mockResolvedValueOnce(gated({ state: 'EXPIRED' }));
      expect((await open()).result.current.view).toEqual({ kind: 'ended', reason: 'EXPIRED' });
      start.mockResolvedValueOnce(gated({ state: 'CANCELLED', cancelReason: 'VACANCY_CLOSED' }));
      expect((await open()).result.current.view).toEqual({ kind: 'paused' });
    });

    it('versão sem texto no bundle → fase update, e o serviço é chamado 1 vez (sem loop)', async () => {
      start.mockResolvedValue(gated({ noticeVersion: 'aviso-99' }));
      const { result } = await open();
      expect(result.current.view).toEqual({ kind: 'update' });
      expect(start).toHaveBeenCalledTimes(1);
    });

    it('noticeRequired com noticeVersion null → update (nunca error)', async () => {
      start.mockResolvedValue(gated({ noticeVersion: null }));
      expect((await open()).result.current.view).toEqual({ kind: 'update' });
    });

    it('acceptNotice manda a versão que a view trouxe e a view vira a primeira pergunta', async () => {
      start.mockResolvedValue(gated());
      acceptNotice.mockResolvedValue(view());
      const { result } = await open();
      await act(async () => { await result.current.acceptNotice(); });
      expect(acceptNotice).toHaveBeenCalledWith('s1', 'aviso-1');
      expect(result.current.view).toMatchObject({ kind: 'question', current: 1 });
    });

    it('o aceite manda a versão DA VIEW, não uma constante do front (aviso-2 só existe neste teste)', async () => {
      const bucket = NOTICE_TEXT_KEY as Record<string, string>;
      bucket['aviso-2'] = bucket['aviso-1'];
      try {
        start.mockResolvedValue(gated({ noticeVersion: 'aviso-2' }));
        acceptNotice.mockResolvedValue(view());
        const { result } = await open();
        await act(async () => { await result.current.acceptNotice(); });
        expect(acceptNotice).toHaveBeenCalledWith('s1', 'aviso-2');
      } finally {
        delete bucket['aviso-2'];
      }
    });

    it('NOTICE_VERSION_STALE no aceite refaz start() e mostra a versão nova', async () => {
      start.mockResolvedValueOnce(gated());
      acceptNotice.mockRejectedValue(new PrescreeningError('NOTICE_VERSION_STALE', 409));
      const { result } = await open();
      start.mockResolvedValueOnce(gated({ noticeVersion: 'aviso-1' }));
      await act(async () => { await result.current.acceptNotice(); });
      expect(start).toHaveBeenCalledTimes(2);
      expect(result.current.view).toMatchObject({ kind: 'notice', version: 'aviso-1' });
    });

    it('falha de rede no aceite: continua no aviso, devolve false e sendError', async () => {
      start.mockResolvedValue(gated());
      acceptNotice.mockRejectedValue(new PrescreeningError('UPSTREAM_UNAVAILABLE', 503));
      const { result } = await open();
      let ok = true;
      await act(async () => { ok = await result.current.acceptNotice(); });
      expect(ok).toBe(false);
      expect(result.current.view.kind).toBe('notice');
      expect(result.current.sendError).toBe('UPSTREAM_UNAVAILABLE');
    });

    it('duplo clique no aceite: o serviço recebe 1 chamada', async () => {
      start.mockResolvedValue(gated());
      let release: (v: PrescreeningSessionView) => void = () => {};
      acceptNotice.mockReturnValue(new Promise<PrescreeningSessionView>((r) => { release = r; }));
      const { result } = await open();
      let a: Promise<boolean> = Promise.resolve(false);
      await act(async () => { a = result.current.acceptNotice(); await result.current.acceptNotice(); });
      await act(async () => { release(view()); await a; });
      expect(acceptNotice).toHaveBeenCalledTimes(1);
    });

    it('NOTICE_REQUIRED no submit dispara start() e a tela volta ao aviso (não cai em GENERIC)', async () => {
      start.mockResolvedValueOnce(view());
      submitAnswer.mockRejectedValue(new PrescreeningError('NOTICE_REQUIRED', 409));
      const { result } = await open();
      start.mockResolvedValueOnce(gated());
      let ok = true;
      await act(async () => { ok = await result.current.submit('x'); });
      expect(ok).toBe(false);
      expect(start).toHaveBeenCalledTimes(2);
      expect(result.current.view.kind).toBe('notice');
      expect(result.current.sendError).toBeNull();
    });
  });
});
