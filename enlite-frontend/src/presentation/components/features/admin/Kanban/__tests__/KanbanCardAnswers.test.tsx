import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { PrescreeningAnswerQuestion, PrescreeningAnswersResult } from '@domain/entities/PrescreeningAnswers';
import es from '@infrastructure/i18n/locales/es.json';
import { KanbanCardAnswers } from '../KanbanCardAnswers';

const { can, load } = vi.hoisted(() => ({ can: vi.fn(), load: vi.fn() }));
vi.mock('@presentation/hooks/useCellAccess', () => ({ useHasCell: can }));
vi.mock('@infrastructure/http/AdminPrescreeningAnswersApiService', () => ({ fetchPrescreeningAnswers: load }));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, vars: Record<string, unknown> = {}) => {
      const v = key.split('.').reduce<unknown>((o, k) => (o as Record<string, unknown>)?.[k], es);
      if (typeof v !== 'string') throw new Error(`chave sem texto: ${key}`);
      return v.replace(/\{\{(\w+)\}\}/g, (_, k: string) => String(vars[k]));
    },
  }),
}));

const q = (position: number, over: Partial<PrescreeningAnswerQuestion> = {}): PrescreeningAnswerQuestion => ({
  questionId: `q${position}`, position, text: `Pregunta ${position}`, answer: `Respuesta ${position}`,
  status: 'GRADED', grade: { cumple: 'si', motivo: 'cumple' }, ...over,
});
const unanswered = { answer: null, status: 'NOT_REACHED', grade: null } as const;
const service = (verdict: 'QUALIFIED' | 'NOT_QUALIFIED' | 'IN_DOUBT' | null, ...questions: PrescreeningAnswerQuestion[]): PrescreeningAnswersResult =>
  ({ source: 'SERVICE', verdict, questions });

const parentClick = vi.fn();
const parentPointer = vi.fn();
async function openWith(result: PrescreeningAnswersResult) {
  load.mockResolvedValue(result);
  render(<div onClick={parentClick} onPointerDown={parentPointer}><KanbanCardAnswers vacancyId="v" workerId="w" workerName="Persona Inventada" /></div>);
  fireEvent.click(screen.getByTestId('answers-button'));
  await waitFor(() => expect(screen.queryByTestId('answers-loading')).toBeNull());
  return screen.getByTestId('answers-modal');
}
const row = (n: number) => screen.getByTestId(`answers-q-${n}`);

beforeAll(() => {
  // jsdom não implementa <dialog>.showModal/close.
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; this.dispatchEvent(new Event('close')); };
});
beforeEach(() => { vi.clearAllMocks(); can.mockReturnValue(true); });

describe('KanbanCardAnswers', () => {
  it('sem a célula o botão não existe e nada é buscado', () => {
    can.mockReturnValue(false);
    render(<KanbanCardAnswers vacancyId="v" workerId="w" workerName={null} />);
    expect(screen.queryByTestId('answers-button')).toBeNull();
    expect(can).toHaveBeenCalledWith('prescreening_answers', 'read');
    expect(load).not.toHaveBeenCalled();
  });

  it('reprovada: o que não cumpre e o duvidoso abrem; o que cumpre fica fechado', async () => {
    const modal = await openWith(service('NOT_QUALIFIED',
      q(1, { grade: { cumple: 'no', motivo: 'contradice' } }), q(2), q(3, { grade: { cumple: 'no_se', motivo: 'ambigua' } })));
    expect(within(modal).getByText('Persona Inventada')).toBeTruthy();
    expect(load).toHaveBeenCalledTimes(1); // cada busca vira uma linha na trilha de acesso
    expect(screen.getByTestId('answers-summary').textContent).toBe('No pasó la preselección');
    expect([1, 2, 3].map((n) => (row(n) as HTMLDetailsElement).open)).toEqual([true, false, true]);
    expect(within(row(1)).getByTestId('answers-text').textContent).toBe('Respuesta 1');
    expect(within(row(1)).getByTestId('answers-conclusion').textContent).toBe('No cumple: dice algo distinto de lo que se pide');
    expect(within(row(3)).getByTestId('answers-conclusion').textContent).toBe('Con dudas: no queda claro qué quiso decir');
  });

  it('sin terminar: muestra dónde se quedó y no lista las siguientes', async () => {
    await openWith(service(null, q(1), q(2, unanswered), q(3, unanswered)));
    expect(screen.getByTestId('answers-summary').textContent).toBe('Se quedó en la pregunta 2 de 3');
    expect(row(2).textContent).toContain('Todavía no respondió');
    expect(screen.queryByTestId('answers-q-3')).toBeNull();
  });

  it('corte antecipado: com veredito, pergunta não respondida não aparece', async () => {
    await openWith(service('NOT_QUALIFIED', q(1, { grade: { cumple: 'no', motivo: 'no_responde' } }), q(2, unanswered)));
    expect(screen.queryByTestId('answers-q-2')).toBeNull();
  });

  it('falha do motor vira dúvida aberta; pergunta não avaliada fica neutra e fechada', async () => {
    await openWith(service('IN_DOUBT', q(1, { status: 'ENGINE_FAILURE', grade: null }), q(2, { status: 'NOT_ANALYZED', grade: null })));
    expect(within(row(1)).getByTestId('answers-conclusion').textContent).toBe('Con dudas: la IA no pudo analizar la respuesta');
    expect((row(1) as HTMLDetailsElement).open).toBe(true);
    expect(within(row(2)).getByTestId('answers-conclusion').textContent).toBe('No se evalúa');
    expect((row(2) as HTMLDetailsElement).open).toBe(false);
  });

  it('Talentum: todas abertas, sem conclusão inventada', async () => {
    const old = { questionId: 'q1', position: 1, text: 'Pregunta vieja', answer: 'Respuesta vieja' };
    await openWith({ source: 'TALENTUM', verdict: 'NOT_QUALIFIED', questions: [old] });
    expect(screen.getByTestId('answers-summary').textContent).toBe('No pasó la preselección · respondió en el sistema anterior');
    expect((row(1) as HTMLDetailsElement).open).toBe(true);
    expect(row(1).textContent).toContain('Respuesta vieja');
    expect(within(row(1)).queryByTestId('answers-conclusion')).toBeNull();
    expect(within(row(1)).queryByRole('img')).toBeNull();
  });

  it('Talentum sem resposta nenhuma', async () => {
    await openWith({ source: 'TALENTUM', verdict: null, questions: [] });
    expect(screen.getByTestId('answers-summary').textContent).toBe('Sin resultado · respondió en el sistema anterior');
    expect(screen.getByTestId('answers-empty').textContent).toBe('No respondió ninguna pregunta.');
  });

  it('sem sessão: NONE; serviço fora: aviso e "Reintentar" busca de novo', async () => {
    await openWith({ source: 'UNAVAILABLE' });
    load.mockResolvedValue({ source: 'NONE' });
    fireEvent.click(within(screen.getByTestId('answers-unavailable')).getByRole('button'));
    expect(await screen.findByTestId('answers-none')).toBeTruthy();
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('clique e arraste dentro da modal não chegam ao card; fechar desmonta', async () => {
    await openWith(service('QUALIFIED', q(1)));
    fireEvent.pointerDown(row(1));
    fireEvent.click(row(1));
    fireEvent.click(screen.getByTestId('answers-close'));
    expect(parentPointer).not.toHaveBeenCalled();
    expect(parentClick).not.toHaveBeenCalled();
    expect(screen.queryByTestId('answers-modal')).toBeNull();
  });
});
