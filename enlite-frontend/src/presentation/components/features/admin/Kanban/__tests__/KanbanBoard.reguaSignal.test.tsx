import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { KanbanBoard } from '../KanbanBoard';
import type { FunnelStages } from '@hooks/admin/useWJAFunnel';

// Spec 123 (DF-14): o board entrega os sinais da régua do card e o clique do botão chega ao onResolveSignal.
// Mocks de infraestrutura no mesmo molde do KanbanBoard.test.tsx.
vi.mock('react-router-dom', () => ({ useNavigate: () => vi.fn() }));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: string | { defaultValue?: string }) =>
      typeof options === 'string' ? options : (options && options.defaultValue) ?? key,
  }),
}));
vi.mock('@dnd-kit/core', () => ({
  DndContext: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DragOverlay: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  useSensor: vi.fn(),
  useSensors: vi.fn(() => []),
  PointerSensor: vi.fn(),
  closestCenter: vi.fn(),
  useDroppable: () => ({ setNodeRef: vi.fn(), isOver: false }),
  useDraggable: () => ({ attributes: {}, listeners: {}, setNodeRef: vi.fn(), transform: null, isDragging: false }),
}));
vi.mock('@presentation/components/features/admin/VacancyDetail/Funnel/ContactNotesModal', () => ({ ContactNotesModal: () => null }));
vi.mock('@infrastructure/http/AdminPresentationInviteApiService', () => ({
  AdminPresentationInviteApiService: { last: vi.fn(async () => ({})), invite: vi.fn() },
}));

const stages = (reguaSignals?: Array<{ id: string; kind: 'CALL_PROFILE'; createdAt: string }>): FunnelStages => {
  const empty: FunnelStages = {
    COMPATIBLE: [], INVITED: [], INICIADO: [], PRE_SCREENING: [], IN_PROGRESS: [], BLOQUEADO: [],
    COMPLETED: [], SELECTED: [], QUICK_RESPONSE_TEAM: [], REJECTED: [],
  };
  empty.COMPLETED = [{
    id: 'card-1', encuadreId: 'enc-1', workerId: null, workerName: 'Ficticia QA', workerPhone: null, occupation: 'AT',
    interviewDate: null, interviewTime: null, meetLink: null, resultado: null, attended: null, rejectionReasonCategory: null,
    rejectionReason: null, matchScore: 80, talentumStatus: null, workZone: 'Palermo', redireccionamiento: null, reguaSignals,
  } as unknown as FunnelStages['COMPLETED'][0]];
  return empty;
};
const SIGNAL = [{ id: 's1', kind: 'CALL_PROFILE' as const, createdAt: '2026-12-17T10:00:00Z' }];
const move = vi.fn(async () => null);

beforeEach(() => { vi.clearAllMocks(); });

describe('KanbanBoard — sinal da régua no card (spec 123)', () => {
  it('mostra o chip do sinal e o botão "Ligação feita" chama onResolveSignal(sinal, resolução)', async () => {
    const onResolveSignal = vi.fn(async () => undefined);
    render(<KanbanBoard stages={stages(SIGNAL)} vacancyId="v1" onMove={move} onResolveSignal={onResolveSignal} />);
    expect(screen.getByTestId('regua-signal-chip-s1')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('regua-signal-action-s1-CALL_DONE'));
    await waitFor(() => expect(onResolveSignal).toHaveBeenCalledWith('s1', 'CALL_DONE'));
  });

  it('sem onResolveSignal (vaga em leitura): só o chip, sem botões', () => {
    render(<KanbanBoard stages={stages(SIGNAL)} vacancyId="v1" onMove={move} />);
    expect(screen.getByTestId('regua-signal-chip-s1')).toBeInTheDocument();
    expect(screen.queryByTestId('regua-signal-action-s1-CALL_DONE')).toBeNull();
  });

  it('card sem sinal não renderiza bloco de sinal', () => {
    render(<KanbanBoard stages={stages(undefined)} vacancyId="v1" onMove={move} onResolveSignal={vi.fn()} />);
    expect(screen.queryByTestId(/^regua-signal-/)).toBeNull();
  });
});
