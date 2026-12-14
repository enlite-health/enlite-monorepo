/** KanbanCardGrades (spec 116, D-17): bloco sob demanda; NONE e UNAVAILABLE distintos; sem texto de resposta. */
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { KanbanCardGrades } from '../KanbanCardGrades';
import type { PrescreeningGradesResult } from '@domain/entities/PrescreeningGrades';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (k: string) => k }) }));

const SERVICE: PrescreeningGradesResult = {
  source: 'SERVICE',
  verdict: { label: 'QUALIFIED', ruleFired: 'ABOVE_CUTOFF', score: 8.5, cutoff: 6, decidedAt: '2026-12-01T12:00:00.000Z' },
  questions: [
    { questionId: 'q1', position: 1, text: 'Pergunta inventada um', weight: 1, required: true, status: 'GRADED', grade: { cumple: 'si', nota: 9, motivo: 'cumple', samples: 3 } },
    { questionId: 'q2', position: 2, text: 'Pergunta inventada dois', weight: 1, required: false, status: 'NOT_REACHED', grade: null },
  ],
};

async function open(result: PrescreeningGradesResult) {
  const load = vi.fn().mockResolvedValue(result);
  render(<KanbanCardGrades vacancyId="v" workerId="w" load={load} />);
  expect(screen.queryByTestId('grades-block')).toBeNull();
  fireEvent.click(screen.getByTestId('grades-button'));
  await waitFor(() => expect(screen.queryByTestId('grades-loading')).toBeNull());
  expect(load).toHaveBeenCalledWith('v', 'w');
}

describe('KanbanCardGrades', () => {
  it('SERVICE: media, corte, regra e nota/cumple/motivo por pergunta', async () => {
    await open(SERVICE);
    expect(screen.getByTestId('grades-average')).toHaveTextContent('admin.kanban.grades.average: 8.5');
    expect(screen.getByTestId('grades-q-1')).toHaveTextContent('9');
    expect(screen.getByTestId('grades-q-1')).toHaveTextContent('admin.kanban.grades.cumple.si');
    expect(screen.getByTestId('grades-q-2')).toHaveTextContent('admin.kanban.grades.status.NOT_REACHED');
  });
  it('SERVICE sem veredito', async () => {
    await open({ ...SERVICE, verdict: null } as PrescreeningGradesResult);
    expect(screen.getByTestId('grades-no-verdict')).toBeInTheDocument();
    expect(screen.queryByTestId('grades-average')).toBeNull();
  });
  it('NONE e UNAVAILABLE mostram textos diferentes', async () => {
    await open({ source: 'NONE' });
    expect(screen.getByTestId('grades-none')).toBeInTheDocument();
    expect(screen.queryByTestId('grades-unavailable')).toBeNull();
  });
  it('UNAVAILABLE nunca mostra "sem notas"', async () => {
    await open({ source: 'UNAVAILABLE' });
    expect(screen.getByTestId('grades-unavailable')).toBeInTheDocument();
    expect(screen.queryByTestId('grades-none')).toBeNull();
  });
});
