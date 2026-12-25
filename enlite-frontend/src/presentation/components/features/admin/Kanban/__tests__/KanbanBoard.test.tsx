import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within, fireEvent, act, waitFor } from '@testing-library/react';
import { KanbanBoard } from '../KanbanBoard';
import type { FunnelStages } from '@hooks/admin/useWJAFunnel';

// ── react-router-dom mock ────────────────────────────────────────────────────
const mockNavigate = vi.fn();
vi.mock('react-router-dom', () => ({
  useNavigate: () => mockNavigate,
}));

// ── i18n mock — returns the key so we can assert exact i18n paths ────────────
// Supports both call shapes used across the Kanban components:
//   t(key, 'stringFallback')            — e.g. rejection labels
//   t(key, { defaultValue, count, ... }) — e.g. blocked reason / attempt count
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: string | { defaultValue?: string; count?: number }) => {
      if (typeof options === 'string') return options;
      if (options && typeof options === 'object') return options.defaultValue ?? key;
      return key;
    },
  }),
}));

// ── dnd-kit mocks ────────────────────────────────────────────────────────────
let droppableIds: { id: string; disabled: boolean }[] = [];
let draggableIds: { id: string; disabled: boolean }[] = [];
// Capturado do DndContext real (KanbanBoardShell) — permite simular o INÍCIO
// do arrasto sem depender de pointer events reais do dnd-kit em jsdom.
let capturedOnDragStart: ((e: { active: { id: string } }) => void) | null = null;
// Capturado junto (P20b, DX-5.16) — permite simular o FIM do arrasto (`over`)
// sem depender do dnd-kit real; o shell é o de verdade (não mockado neste
// arquivo), então `handleDragEnd`/`onDrop` rodam como em produção.
let capturedOnDragEnd: ((e: { over: { id: string } | null }) => void) | null = null;

vi.mock('@dnd-kit/core', () => ({
  DndContext: ({
    children,
    onDragStart,
    onDragEnd,
  }: {
    children: React.ReactNode;
    onDragStart?: (e: { active: { id: string } }) => void;
    onDragEnd?: (e: { over: { id: string } | null }) => void;
  }) => {
    capturedOnDragStart = onDragStart ?? null;
    capturedOnDragEnd = onDragEnd ?? null;
    return <div data-testid="dnd-context">{children}</div>;
  },
  DragOverlay: ({ children }: { children: React.ReactNode }) => <div data-testid="drag-overlay">{children}</div>,
  useSensor: vi.fn(),
  useSensors: vi.fn(() => []),
  PointerSensor: vi.fn(),
  closestCenter: vi.fn(),
  useDroppable: ({ id, disabled }: { id: string; disabled?: boolean }) => {
    droppableIds.push({ id, disabled: !!disabled });
    return { setNodeRef: vi.fn(), isOver: false };
  },
  useDraggable: ({ id, disabled }: { id: string; disabled?: boolean }) => {
    draggableIds.push({ id, disabled: !!disabled });
    return {
      attributes: { 'data-draggable-id': id },
      listeners: {},
      setNodeRef: vi.fn(),
      transform: null,
      isDragging: false,
    };
  },
}));

// ── Typography mock (renders children directly) ──────────────────────────────
vi.mock('@presentation/components/atoms/Typography', () => ({
  Typography: ({ children, ...props }: { children: React.ReactNode; [k: string]: unknown }) => (
    <span {...props}>{children}</span>
  ),
}));

// ── lucide-react mock ────────────────────────────────────────────────────────
vi.mock('lucide-react', () => ({
  CalendarClock: (props: Record<string, unknown>) => <svg data-testid="icon-calendar-clock" {...props} />,
  MapPin: (props: Record<string, unknown>) => <svg data-testid="icon-map-pin" {...props} />,
  MessageSquare: (props: Record<string, unknown>) => <svg data-testid="icon-message-square" {...props} />,
  Send: (props: Record<string, unknown>) => <svg data-testid="icon-send" {...props} />,
  Phone: (props: Record<string, unknown>) => <svg data-testid="icon-phone" {...props} />,
  Star: (props: Record<string, unknown>) => <svg data-testid="icon-star" {...props} />,
  ArrowRightLeft: (props: Record<string, unknown>) => <svg data-testid="icon-move" {...props} />,
  ChevronDown: (props: Record<string, unknown>) => <svg data-testid="icon-chevron" {...props} />,
  ChevronsLeft: (props: Record<string, unknown>) => <svg data-testid="icon-collapse" {...props} />,
  ChevronsRight: (props: Record<string, unknown>) => <svg data-testid="icon-expand" {...props} />,
  UserCheck: (props: Record<string, unknown>) => <svg data-testid="icon-user-check" {...props} />,
}));

// ── ContactNotesModal mock — evita montar o hook/data-fetching real ──────────
vi.mock('@presentation/components/features/admin/VacancyDetail/Funnel/ContactNotesModal', () => ({
  ContactNotesModal: ({
    vacancyId,
    workerId,
    workerName,
    onClose,
  }: {
    vacancyId: string;
    workerId: string;
    workerName: string | null;
    onClose: () => void;
  }) => (
    <div data-testid="contact-notes-modal" data-vacancy-id={vacancyId} data-worker-id={workerId} data-worker-name={workerName ?? ''}>
      <button data-testid="contact-notes-close" onClick={onClose}>fechar</button>
    </div>
  ),
}));

// ── Último convite de presentación — rede fora do teste (043 A3) ─────────────
vi.mock('@infrastructure/http/AdminPresentationInviteApiService', () => ({
  AdminPresentationInviteApiService: { last: vi.fn(async () => ({})), invite: vi.fn() },
}));

// ── Helpers ──────────────────────────────────────────────────────────────────

function makeEncuadre(overrides: Partial<FunnelStages['INVITED'][0]> = {}) {
  return {
    id: overrides.id ?? crypto.randomUUID(),
    encuadreId: overrides.encuadreId ?? crypto.randomUUID(),
    workerId: null,
    workerName: 'María García',
    workerPhone: '+54 11 1234',
    occupation: 'AT',
    interviewDate: null,
    interviewTime: null,
    meetLink: null,
    resultado: null,
    attended: null,
    rejectionReasonCategory: null,
    rejectionReason: null,
    matchScore: 85,
    talentumStatus: null,
    workZone: 'Palermo',
    redireccionamiento: null,
    ...overrides,
  };
}

function emptyStages(): FunnelStages {
  return {
    COMPATIBLE: [],
    INVITED: [],
    INICIADO: [],
    PRE_SCREENING: [],
    IN_PROGRESS: [],
    BLOQUEADO: [],
    COMPLETED: [],
    SELECTED: [],
    QUICK_RESPONSE_TEAM: [],
    REJECTED: [],
  };
}

const noop = vi.fn(async () => null);

// ── Setup ────────────────────────────────────────────────────────────────────

beforeEach(() => {
  droppableIds = [];
  draggableIds = [];
  capturedOnDragStart = null;
  capturedOnDragEnd = null;
  vi.clearAllMocks();
});

// ── Visual Rendering ─────────────────────────────────────────────────────────

describe('KanbanBoard — column rendering', () => {
  it('renders all 9 columns', () => {
    render(<KanbanBoard stages={emptyStages()} vacancyId="test-vacancy" onMove={noop} />);

    const expectedColumns = [
      'COMPATIBLE', 'INVITED', 'INICIADO', 'PRE_SCREENING', 'BLOQUEADO', 'COMPLETED',
      'SELECTED', 'QUICK_RESPONSE_TEAM', 'REJECTED',
    ];

    for (const id of expectedColumns) {
      expect(screen.getByTestId(`kanban-column-${id}`)).toBeInTheDocument();
    }
  });

  it('renders columns in correct order (COMPATIBLE → INVITED → INICIADO → PRE_SCREENING → BLOQUEADO → COMPLETED → SELECTED → QUICK_RESPONSE_TEAM → REJECTED)', () => {
    render(<KanbanBoard stages={emptyStages()} vacancyId="test-vacancy" onMove={noop} />);

    const columns = screen.getAllByTestId(/^kanban-column-[A-Z_]+$/);
    const ids = columns.map((el) => el.getAttribute('data-testid')!.replace('kanban-column-', ''));

    expect(ids).toEqual([
      'COMPATIBLE', 'INVITED', 'INICIADO', 'PRE_SCREENING', 'BLOQUEADO', 'COMPLETED',
      'SELECTED', 'QUICK_RESPONSE_TEAM', 'REJECTED',
    ]);
  });

  it('displays internationalized column titles via i18n keys', () => {
    render(<KanbanBoard stages={emptyStages()} vacancyId="test-vacancy" onMove={noop} />);

    expect(screen.getByText('admin.kanban.columns.INVITED')).toBeInTheDocument();
    expect(screen.getByText('admin.kanban.columns.INICIADO')).toBeInTheDocument();
    expect(screen.getByText('admin.kanban.columns.PRE_SCREENING')).toBeInTheDocument();
    expect(screen.getByText('admin.kanban.columns.COMPLETED')).toBeInTheDocument();
    expect(screen.getByText('admin.kanban.columns.SELECTED')).toBeInTheDocument();
    expect(screen.getByText('admin.kanban.columns.REJECTED')).toBeInTheDocument();
  });

  it('shows correct card count per column', () => {
    const stages = emptyStages();
    stages.INICIADO = [makeEncuadre(), makeEncuadre()];
    stages.COMPLETED = [makeEncuadre()];

    render(<KanbanBoard stages={stages} vacancyId="test-vacancy" onMove={noop} />);

    const iniciadoCol = screen.getByTestId('kanban-column-INICIADO');
    expect(within(iniciadoCol).getByText('2')).toBeInTheDocument();

    const completedCol = screen.getByTestId('kanban-column-COMPLETED');
    expect(within(completedCol).getByText('1')).toBeInTheDocument();

    const invitedCol = screen.getByTestId('kanban-column-INVITED');
    expect(within(invitedCol).getByText('0')).toBeInTheDocument();
  });

  it('renders cards inside the correct column', () => {
    const stages = emptyStages();
    stages.COMPLETED = [makeEncuadre({ id: 'enc-1', workerName: 'Carlos López' })];

    render(<KanbanBoard stages={stages} vacancyId="test-vacancy" onMove={noop} />);

    const completedCol = screen.getByTestId('kanban-column-COMPLETED');
    expect(within(completedCol).getByTestId('kanban-card-enc-1')).toBeInTheDocument();
    expect(within(completedCol).getByText('Carlos López')).toBeInTheDocument();
  });

  it('IN_PROGRESS entra na coluna PRE_SCREENING (DX-2.1: sources une PRE_SCREENING + IN_PROGRESS)', () => {
    const stages = emptyStages();
    stages.PRE_SCREENING = [makeEncuadre({ id: 'a', workerName: 'Pre Screening Worker' })];
    stages.IN_PROGRESS = [makeEncuadre({ id: 'b', workerName: 'In Progress Worker' })];

    render(<KanbanBoard stages={stages} vacancyId="test-vacancy" onMove={noop} />);

    const preScreeningCol = screen.getByTestId('kanban-column-PRE_SCREENING');
    expect(within(preScreeningCol).getByTestId('kanban-card-a')).toBeInTheDocument();
    expect(within(preScreeningCol).getByTestId('kanban-card-b')).toBeInTheDocument();
    expect(within(preScreeningCol).getByTestId('kanban-column-PRE_SCREENING-count')).toHaveTextContent('2');
  });
});

// ── Ordenação por distância (DX-3.11) ───────────────────────────────────────────

describe('KanbanBoard — ordem por km dentro da coluna', () => {
  it('ordena os cards por km crescente, com sem-distância no fim', () => {
    const c40 = makeEncuadre({ id: 'c40', distanceKm: 40 });
    const cNull = makeEncuadre({ id: 'cNull', distanceKm: null });
    const c3 = makeEncuadre({ id: 'c3', distanceKm: 3 });
    const c12 = makeEncuadre({ id: 'c12', distanceKm: 12 });
    const stages = emptyStages();
    stages.INVITED = [c40, cNull, c3, c12];

    render(<KanbanBoard stages={stages} vacancyId="test-vacancy" onMove={noop} />);

    const invitedCol = screen.getByTestId('kanban-column-INVITED');
    const cards = within(invitedCol).getAllByTestId(/^kanban-card-/);
    const ids = cards.map((el) => el.getAttribute('data-testid')!.replace('kanban-card-', ''));
    expect(ids).toEqual(['c3', 'c12', 'c40', 'cNull']);
  });
});

// ── Drag & Drop Behavior ─────────────────────────────────────────────────────

describe('KanbanBoard — drag & drop rules', () => {
  // Só o prescreening move até Completado (Gabriel, 21/12). As colunas alimentadas por ele ficam
  // registradas para COLISÃO: soltar sobre elas cancela o drop, em vez do closestCenter jogar o
  // card na coluna habilitada mais próxima (o "pulo de coluna" que a operação via).
  it.each(['INICIADO', 'PRE_SCREENING', 'COMPLETED'])(
    'soltar um card de Invitados sobre %s não move nada (nem para a coluna vizinha)',
    (columnId) => {
      const stages = emptyStages();
      stages.INVITED = [makeEncuadre({ id: 'enc-x', encuadreId: 'enc-x-id' })];
      render(<KanbanBoard stages={stages} vacancyId="test-vacancy" onMove={noop} />);

      act(() => capturedOnDragStart!({ active: { id: 'enc-x' } }));
      act(() => capturedOnDragEnd!({ over: { id: columnId } }));

      expect(noop).not.toHaveBeenCalled();
      expect(droppableIds.filter((d) => d.id === columnId).slice(-1)[0]?.disabled).toBe(false);
    },
  );

  it('não existe coluna IN_PROGRESS (D433: mesclada em Pre Screening); BLOQUEADO existe (067) e não aceita drop', () => {
    render(<KanbanBoard stages={emptyStages()} vacancyId="test-vacancy" onMove={noop} />);

    expect(screen.queryByTestId('kanban-column-IN_PROGRESS')).not.toBeInTheDocument();
    expect(droppableIds.find((d) => d.id === 'IN_PROGRESS')).toBeUndefined();
    expect(screen.getByTestId('kanban-column-BLOQUEADO')).toBeInTheDocument();
    // 067 FR-06: só leitura — o card sai de Bloqueados quando o prestador fica apto, não por arrasto.
    // Registrada para COLISÃO no dnd-kit (o drop sobre ela é cancelado pelo shell), mas nunca como destino válido.
    expect(droppableIds.find((d) => d.id === 'BLOQUEADO')?.disabled).toBe(false);
  });

  it('keeps droppable enabled on INVITED, SELECTED, and REJECTED columns', () => {
    render(<KanbanBoard stages={emptyStages()} vacancyId="test-vacancy" onMove={noop} />);

    const droppableColumns = droppableIds.filter((d) =>
      ['INVITED', 'SELECTED', 'REJECTED'].includes(d.id),
    );

    expect(droppableColumns).toHaveLength(3);
    for (const col of droppableColumns) {
      expect(col.disabled).toBe(false);
    }
  });

  it('INVITED column is droppable (F4 change)', () => {
    render(<KanbanBoard stages={emptyStages()} vacancyId="test-vacancy" onMove={noop} />);

    const invitedDroppable = droppableIds.find((d) => d.id === 'INVITED');
    expect(invitedDroppable).toBeTruthy();
    expect(invitedDroppable?.disabled).toBe(false);
  });

  it('renders draggable cards inside INICIADO column (drag FROM is allowed)', () => {
    const stages = emptyStages();
    stages.INICIADO = [makeEncuadre({ id: 'enc-drag' })];

    render(<KanbanBoard stages={stages} vacancyId="test-vacancy" onMove={noop} />);

    const card = screen.getByTestId('kanban-card-enc-drag');
    expect(card).toBeInTheDocument();
    expect(card.closest('[data-draggable-id]')).toBeTruthy();
  });

  it('renders draggable cards inside PRE_SCREENING column (drag FROM is allowed)', () => {
    const stages = emptyStages();
    stages.PRE_SCREENING = [makeEncuadre({ id: 'enc-pre-drag' })];

    render(<KanbanBoard stages={stages} vacancyId="test-vacancy" onMove={noop} />);

    const card = screen.getByTestId('kanban-card-enc-pre-drag');
    expect(card).toBeInTheDocument();
    expect(card.closest('[data-draggable-id]')).toBeTruthy();
  });
});

// ── P20b: o board não envia PUT de auto-movimento (DX-5.16) ────────────────
// Achado do P20: `closestCenter` (dnd-kit) resolve o drop sobre uma coluna
// `droppable:false` (ex.: Compatíveis) para a coluna HABILITADA de centro mais
// próximo, que pode ser a própria origem — o drop "vira" um PUT INVITED→INVITED.
// `handleDrop` (KanbanBoard.tsx) agora corta ANTES de qualquer regra do funil
// quando `fromColumnId === toColumnId`. `capturedOnDragEnd` simula o `over` do
// dnd-kit real (mockado só no primitive, o shell/handleDrop rodam de verdade).
describe('KanbanBoard — não envia PUT de auto-movimento (DX-5.16)', () => {
  it('over resolvido para a própria coluna de origem: onMove NÃO é chamado', () => {
    const stages = emptyStages();
    stages.INVITED = [makeEncuadre({ id: 'enc-self', encuadreId: 'enc-self-id' })];

    render(<KanbanBoard stages={stages} vacancyId="test-vacancy" onMove={noop} />);

    act(() => capturedOnDragStart!({ active: { id: 'enc-self' } }));
    act(() => capturedOnDragEnd!({ over: { id: 'INVITED' } }));

    expect(noop).not.toHaveBeenCalled();
  });

  it('controle positivo: over numa coluna droppable DIFERENTE da origem chama onMove', () => {
    const stages = emptyStages();
    stages.REJECTED = [makeEncuadre({ id: 'enc-cross', encuadreId: 'enc-cross-id' })];

    render(<KanbanBoard stages={stages} vacancyId="test-vacancy" onMove={noop} />);

    act(() => capturedOnDragStart!({ active: { id: 'enc-cross' } }));
    act(() => capturedOnDragEnd!({ over: { id: 'INVITED' } }));

    expect(noop).toHaveBeenCalledWith('enc-cross-id', 'INVITED', undefined, undefined);
  });
});

// ── 067 FR-06: Bloqueados não é destino de arrasto ───────────────────────────
// Soltar com o PONTEIRO sobre a coluna Bloqueados cancela o drop. O `closestCenter` resolveria `over`
// para a vizinha habilitada (Invitados); a P20b continua valendo para qualquer outra coluna não-droppable.
describe('KanbanBoard — soltar sobre Bloqueados não move (067 FR-06)', () => {
  it('over resolvido para a própria coluna Bloqueados: onMove NÃO é chamado e nenhum diálogo abre', () => {
    const stages = emptyStages();
    stages.COMPLETED = [makeEncuadre({ id: 'enc-blk', encuadreId: 'enc-blk-id' })];
    render(<KanbanBoard stages={stages} vacancyId="test-vacancy" onMove={noop} />);

    act(() => capturedOnDragStart!({ active: { id: 'enc-blk' } }));
    expect(screen.getByTestId('kanban-column-BLOQUEADO').className).not.toContain('border-green-400'); // nunca "destino válido"
    act(() => capturedOnDragEnd!({ over: { id: 'BLOQUEADO' } }));

    expect(noop).not.toHaveBeenCalled();
    expect(screen.queryByTestId('role-modal')).not.toBeInTheDocument();
  });

  it('controle P20b: over resolvido para a vizinha habilitada (Invitados) ainda move', () => {
    const stages = emptyStages();
    stages.REJECTED = [makeEncuadre({ id: 'enc-viz', encuadreId: 'enc-viz-id' })];
    render(<KanbanBoard stages={stages} vacancyId="test-vacancy" onMove={noop} />);

    act(() => capturedOnDragStart!({ active: { id: 'enc-viz' } }));
    act(() => capturedOnDragEnd!({ over: { id: 'INVITED' } }));

    expect(noop).toHaveBeenCalledWith('enc-viz-id', 'INVITED', undefined, undefined);
  });
});

// ── Edge Cases ───────────────────────────────────────────────────────────────

describe('KanbanBoard — edge cases', () => {
  it('renders gracefully with all stages empty', () => {
    render(<KanbanBoard stages={emptyStages()} vacancyId="test-vacancy" onMove={noop} />);

    const columns = screen.getAllByTestId(/^kanban-column-[A-Z_]+$/);
    expect(columns).toHaveLength(9);
  });

  it('renders multiple cards across different Talentum columns', () => {
    const stages = emptyStages();
    stages.INICIADO = [makeEncuadre({ id: 'a' })];
    stages.PRE_SCREENING = [makeEncuadre({ id: 'e' })];
    stages.IN_PROGRESS = [makeEncuadre({ id: 'b' }), makeEncuadre({ id: 'c' })];
    stages.COMPLETED = [makeEncuadre({ id: 'd' })];

    render(<KanbanBoard stages={stages} vacancyId="test-vacancy" onMove={noop} />);

    expect(screen.getByTestId('kanban-card-a')).toBeInTheDocument();
    expect(screen.getByTestId('kanban-card-b')).toBeInTheDocument();
    expect(screen.getByTestId('kanban-card-c')).toBeInTheDocument();
    expect(screen.getByTestId('kanban-card-d')).toBeInTheDocument();
    expect(screen.getByTestId('kanban-card-e')).toBeInTheDocument();
  });
});

// ── Worker Name Navigation ──────────────────────────────────────────────────

describe('KanbanBoard — worker name opens the profile in a new tab', () => {
  it('renders the worker name as a link to /admin/workers/:id with target=_blank', () => {
    const stages = emptyStages();
    stages.COMPLETED = [makeEncuadre({ id: 'enc-nav', workerId: 'worker-99', workerName: 'Carlos Test' })];

    render(<KanbanBoard stages={stages} vacancyId="test-vacancy" onMove={noop} />);

    const link = screen.getByRole('link', { name: 'Carlos Test' });
    expect(link).toHaveAttribute('href', '/admin/workers/worker-99');
    expect(link).toHaveAttribute('target', '_blank');
    // Não navega na mesma aba: nenhum navigate() é chamado
    fireEvent.click(link);
    expect(mockNavigate).not.toHaveBeenCalled();
  });

  it('does NOT render a link when workerId is null', () => {
    const stages = emptyStages();
    stages.COMPLETED = [makeEncuadre({ id: 'enc-nolink', workerId: null, workerName: 'No Link' })];

    render(<KanbanBoard stages={stages} vacancyId="test-vacancy" onMove={noop} />);

    expect(screen.queryByRole('link', { name: 'No Link' })).not.toBeInTheDocument();
    // Name should still render as plain text
    expect(screen.getByText('No Link')).toBeInTheDocument();
  });

  it('links the name in cards of all columns', () => {
    const stages = emptyStages();
    stages.INVITED = [makeEncuadre({ id: 'w1', workerId: 'wk-1', workerName: 'Worker A' })];
    stages.QUICK_RESPONSE_TEAM = [makeEncuadre({ id: 'w2', workerId: 'wk-2', workerName: 'Worker B' })];
    stages.SELECTED = [makeEncuadre({ id: 'w3', workerId: 'wk-3', workerName: 'Worker C' })];

    render(<KanbanBoard stages={stages} vacancyId="test-vacancy" onMove={noop} />);

    expect(screen.getByRole('link', { name: 'Worker A' })).toHaveAttribute('href', '/admin/workers/wk-1');
    expect(screen.getByRole('link', { name: 'Worker B' })).toHaveAttribute('href', '/admin/workers/wk-2');
    expect(screen.getByRole('link', { name: 'Worker C' })).toHaveAttribute('href', '/admin/workers/wk-3');
  });
});

// ── Orphan Card Drag Blocking (Fase 1) ───────────────────────────────────────

describe('KanbanBoard — orphan card drag blocking', () => {
  it('disables drag on card with encuadreId=null (orphan)', () => {
    const stages = emptyStages();
    stages.INVITED = [makeEncuadre({ id: 'orphan-wja', encuadreId: null })];

    render(<KanbanBoard stages={stages} vacancyId="test-vacancy" onMove={noop} />);

    const orphanDraggable = draggableIds.find((d) => d.id === 'orphan-wja');
    expect(orphanDraggable, 'Orphan card must be registered in useDraggable').toBeTruthy();
    expect(orphanDraggable?.disabled, 'Orphan card must have disabled=true').toBe(true);
  });

  it('keeps drag enabled on card with valid encuadreId', () => {
    const stages = emptyStages();
    stages.INICIADO = [makeEncuadre({ id: 'enc-with-id', encuadreId: 'real-enc-uuid' })];

    render(<KanbanBoard stages={stages} vacancyId="test-vacancy" onMove={noop} />);

    const cardDraggable = draggableIds.find((d) => d.id === 'enc-with-id');
    expect(cardDraggable, 'Card with encuadreId must be registered in useDraggable').toBeTruthy();
    expect(cardDraggable?.disabled, 'Card with encuadreId must have disabled=false').toBe(false);
  });

  it('renders data-drag-disabled attribute on orphan card wrapper', () => {
    const stages = emptyStages();
    stages.INVITED = [makeEncuadre({ id: 'orphan-vis', encuadreId: null })];

    render(<KanbanBoard stages={stages} vacancyId="test-vacancy" onMove={noop} />);

    const wrapper = screen.getByTestId('kanban-draggable-orphan-vis');
    expect(wrapper.getAttribute('data-drag-disabled')).toBe('true');
  });

  it('does NOT render data-drag-disabled on card with encuadreId', () => {
    const stages = emptyStages();
    stages.SELECTED = [makeEncuadre({ id: 'active-enc', encuadreId: 'uuid-abc' })];

    render(<KanbanBoard stages={stages} vacancyId="test-vacancy" onMove={noop} />);

    const wrapper = screen.getByTestId('kanban-draggable-active-enc');
    expect(wrapper.getAttribute('data-drag-disabled')).not.toBe('true');
  });

  it('mixes orphan and non-orphan cards in same column correctly', () => {
    const stages = emptyStages();
    stages.INVITED = [
      makeEncuadre({ id: 'orphan-1', encuadreId: null }),
      makeEncuadre({ id: 'non-orphan-1', encuadreId: 'enc-uuid-1' }),
    ];

    render(<KanbanBoard stages={stages} vacancyId="test-vacancy" onMove={noop} />);

    const orphan = draggableIds.find((d) => d.id === 'orphan-1');
    const nonOrphan = draggableIds.find((d) => d.id === 'non-orphan-1');

    expect(orphan?.disabled).toBe(true);
    expect(nonOrphan?.disabled).toBe(false);
  });
});

// ── Data da entrevista no card (052: aparece em qualquer coluna) ───────────

describe('KanbanBoard — data da entrevista no card', () => {
  it('mostra a data/hora da entrevista no card de uma coluna qualquer (COMPLETED)', () => {
    const stages = emptyStages();
    stages.COMPLETED = [makeEncuadre({
      id: 'enc-date',
      interviewDate: '2026-03-15T12:00:00',
      interviewTime: '10:30',
    })];

    render(<KanbanBoard stages={stages} vacancyId="test-vacancy" onMove={noop} />);

    const completedCol = screen.getByTestId('kanban-column-COMPLETED');
    expect(within(completedCol).getByText(/10:30/)).toBeInTheDocument();
  });

  it('não desenha o selo com ícone de calendário (era só da coluna que saiu)', () => {
    const stages = emptyStages();
    stages.COMPLETED = [makeEncuadre({
      id: 'enc-comp',
      interviewDate: '2026-03-15T12:00:00',
      interviewTime: '10:30',
    })];

    render(<KanbanBoard stages={stages} vacancyId="test-vacancy" onMove={noop} />);

    const completedCol = screen.getByTestId('kanban-column-COMPLETED');
    expect(within(completedCol).queryByTestId('icon-calendar-clock')).not.toBeInTheDocument();
  });
});

// ── tentativa bloqueada aparece em INICIADO (spec 043) ───────────────────────────────

describe('KanbanBoard — tentativa bloqueada aparece em INICIADO', () => {
  it('renders blocked cards in the INICIADO column with badge, reason and missing fields', () => {
    const stages = emptyStages();
    stages.INICIADO = [makeEncuadre({
      id: 'enc-blocked',
      encuadreId: null,
      isBlocked: true,
      blockedReason: 'registration_incomplete',
      missingFields: ['profession', 'phone'],
      attemptCount: 2,
    })];

    render(<KanbanBoard stages={stages} vacancyId="test-vacancy" onMove={noop} />);

    const iniciadoCol = screen.getByTestId('kanban-column-INICIADO');
    const card = within(iniciadoCol).getByTestId('kanban-card-enc-blocked');

    expect(within(card).getByTestId('blocked-badge')).toBeInTheDocument();
    expect(within(card).getByTestId('blocked-reason')).toBeInTheDocument();
    expect(within(card).getByTestId('blocked-missing-fields')).toBeInTheDocument();
    expect(within(card).getByTestId('blocked-attempt-count')).toBeInTheDocument();
  });

  it('renders blocked card as drag-disabled (encuadreId=null)', () => {
    const stages = emptyStages();
    stages.INICIADO = [makeEncuadre({ id: 'enc-blocked-drag', encuadreId: null, isBlocked: true })];

    render(<KanbanBoard stages={stages} vacancyId="test-vacancy" onMove={noop} />);

    const wrapper = screen.getByTestId('kanban-draggable-enc-blocked-drag');
    expect(wrapper.getAttribute('data-drag-disabled')).toBe('true');
  });

  it('shows correct card count in the INICIADO column', () => {
    const stages = emptyStages();
    stages.INICIADO = [
      makeEncuadre({ id: 'b1', encuadreId: null, isBlocked: true }),
      makeEncuadre({ id: 'b2', encuadreId: null, isBlocked: true }),
    ];

    render(<KanbanBoard stages={stages} vacancyId="test-vacancy" onMove={noop} />);

    const iniciadoCol = screen.getByTestId('kanban-column-INICIADO');
    expect(within(iniciadoCol).getByText('2')).toBeInTheDocument();
  });
});

// ── Notes Button Wiring (contact notes / comentários) ────────────────────────

describe('KanbanBoard — botão de comentários abre o ContactNotesModal', () => {
  it('não renderiza o modal de comentários até o botão do card ser clicado', () => {
    const stages = emptyStages();
    stages.COMPLETED = [makeEncuadre({ id: 'wja-1', workerId: 'wk-1', workerName: 'Marcia Costa' })];

    render(<KanbanBoard stages={stages} vacancyId="vac-77" onMove={noop} />);

    expect(screen.queryByTestId('contact-notes-modal')).not.toBeInTheDocument();
  });

  it('abre o modal com o workerId (par worker×vaga, não o wjaId) e o vacancyId do board ao clicar', () => {
    const stages = emptyStages();
    stages.COMPLETED = [makeEncuadre({ id: 'wja-1', workerId: 'wk-1', workerName: 'Marcia Costa' })];

    render(<KanbanBoard stages={stages} vacancyId="vac-77" onMove={noop} />);

    fireEvent.click(screen.getByTestId('notes-button'));

    const modal = screen.getByTestId('contact-notes-modal');
    expect(modal).toHaveAttribute('data-vacancy-id', 'vac-77');
    expect(modal).toHaveAttribute('data-worker-id', 'wk-1');
    expect(modal).toHaveAttribute('data-worker-name', 'Marcia Costa');
  });

  it('renderiza o botão de comentários em cards de tentativa bloqueada (INICIADO, spec 043) quando workerId está presente — histórico é o mesmo do worker×vaga em qualquer coluna', () => {
    const stages = emptyStages();
    stages.INICIADO = [
      makeEncuadre({ id: 'b1', encuadreId: null, workerId: 'wk-blocked', isBlocked: true, contactNotesCount: 3 }),
    ];

    render(<KanbanBoard stages={stages} vacancyId="vac-77" onMove={noop} />);

    expect(screen.getByTestId('notes-button')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('notes-button'));
    const modal = screen.getByTestId('contact-notes-modal');
    expect(modal).toHaveAttribute('data-worker-id', 'wk-blocked');
  });

  it('não renderiza botão de comentários quando workerId é null (defensivo — não deve ocorrer em bloqueado real)', () => {
    const stages = emptyStages();
    stages.INICIADO = [makeEncuadre({ id: 'b1', encuadreId: null, workerId: null, isBlocked: true })];

    render(<KanbanBoard stages={stages} vacancyId="vac-77" onMove={noop} />);

    expect(screen.queryByTestId('notes-button')).not.toBeInTheDocument();
  });

  it('repassa contactNotesCount do encuadre para o badge do card', () => {
    const stages = emptyStages();
    stages.COMPLETED = [makeEncuadre({ id: 'wja-1', workerId: 'wk-1', contactNotesCount: 4 })];

    render(<KanbanBoard stages={stages} vacancyId="vac-77" onMove={noop} />);

    expect(screen.getByTestId('notes-count-badge')).toHaveTextContent('4');
  });
});

// ── Menu "Mover a…" (alternativa de clique ao arrasto) ───────────────────────

describe('KanbanBoard — menu "Mover a…"', () => {
  it('card movível (com encuadre) mostra o botão "Mover a…"', () => {
    const stages = emptyStages();
    stages.COMPLETED = [makeEncuadre({ id: 'wja-mv', encuadreId: 'enc-mv', workerId: 'wk-1' })];

    render(<KanbanBoard stages={stages} vacancyId="vac-1" onMove={noop} />);

    expect(screen.getByTestId('move-to-button')).toBeInTheDocument();
  });

  it('card órfão (encuadreId=null) NÃO mostra o botão "Mover a…"', () => {
    const stages = emptyStages();
    stages.INVITED = [makeEncuadre({ id: 'orphan', encuadreId: null })];

    render(<KanbanBoard stages={stages} vacancyId="vac-1" onMove={noop} />);

    expect(screen.queryByTestId('move-to-button')).not.toBeInTheDocument();
  });

  it('escolher um destino sem pergunta extra chama onMove(encuadreId, targetStage)', () => {
    const onMove = vi.fn(async () => null);
    const stages = emptyStages();
    stages.COMPLETED = [makeEncuadre({ id: 'wja-mv', encuadreId: 'enc-42', workerId: 'wk-1' })];

    render(<KanbanBoard stages={stages} vacancyId="vac-1" onMove={onMove} />);

    fireEvent.click(screen.getByTestId('move-to-button'));
    fireEvent.click(screen.getByTestId('move-to-option-INVITED'));

    // Fase 4 (DX-4.6): o `move()` interno sempre repassa os 5 argumentos a onMove.
    expect(onMove).toHaveBeenCalledWith('enc-42', 'INVITED', undefined, undefined);
  });

  it('o menu "Mover a…" oferece só Invitados e Seleccionados (nenhum modal de data)', () => {
    const onMove = vi.fn(async () => null);
    const stages = emptyStages();
    stages.COMPLETED = [makeEncuadre({ id: 'wja-mv', encuadreId: 'enc-42', workerId: 'wk-1' })];

    render(<KanbanBoard stages={stages} vacancyId="vac-1" onMove={onMove} />);

    fireEvent.click(screen.getByTestId('move-to-button'));
    const ids = screen.getAllByRole('menuitem').map((b) => b.getAttribute('data-testid'));
    expect(ids).toEqual(['move-to-option-INVITED', 'move-to-option-SELECTED']);

    fireEvent.click(screen.getByTestId('move-to-option-INVITED'));
    expect(onMove).toHaveBeenCalledWith('enc-42', 'INVITED', undefined, undefined);
  });

  it('mover para SELECTED abre o modal de papel antes de chamar onMove', () => {
    const onMove = vi.fn(async () => null);
    const stages = emptyStages();
    stages.COMPLETED = [makeEncuadre({ id: 'wja-sel', encuadreId: 'enc-99', workerId: 'wk-1' })];

    render(<KanbanBoard stages={stages} vacancyId="vac-1" onMove={onMove} />);

    fireEvent.click(screen.getByTestId('move-to-button'));
    fireEvent.click(screen.getByTestId('move-to-option-SELECTED'));

    // Ainda não moveu — pede o papel primeiro.
    expect(onMove).not.toHaveBeenCalled();
    expect(screen.getByTestId('role-modal')).toBeInTheDocument();

    fireEvent.click(within(screen.getByTestId('role-option-rapid-response')).getByRole('radio'));
    fireEvent.click(screen.getByTestId('role-confirm'));

    expect(onMove).toHaveBeenCalledWith('enc-99', 'SELECTED', undefined, 'RAPID_RESPONSE');
  });

  it('card bloqueado NÃO dispensado (INICIADO) tem reject-button; o dispensado (REJECTED) não tem reject nem undismiss (spec 043, E2)', () => {
    const stages = emptyStages();
    // Card bloqueado: sem encuadreId, isBlocked=true (id = worker_blocked_applications.id)
    stages.INICIADO = [
      makeEncuadre({ id: 'ba-live', encuadreId: null, isBlocked: true, blockedReason: 'registration_incomplete', workerName: 'Ana Vivo' }),
    ];
    stages.REJECTED = [
      makeEncuadre({ id: 'ba-42', encuadreId: null, isBlocked: true, isDismissed: true, workerName: 'Diego Trevisan' }),
    ];

    render(<KanbanBoard stages={stages} vacancyId="vac-1" onMove={noop} onRejectBlocked={vi.fn()} />);

    expect(within(screen.getByTestId('kanban-card-ba-live')).getByTestId('reject-button')).toBeInTheDocument();
    const dismissed = screen.getByTestId('kanban-card-ba-42');
    expect(within(dismissed).queryByTestId('reject-button')).not.toBeInTheDocument();
    expect(within(dismissed).queryByTestId('undismiss-button')).not.toBeInTheDocument();
  });

  it('Rechazar no card bloqueado abre o MESMO modal de motivo e chama onRejectBlocked(blockedId, categoria), sem onMove (E2)', async () => {
    const onMove = vi.fn(async () => null);
    const onRejectBlocked = vi.fn().mockResolvedValue(null);
    const stages = emptyStages();
    stages.INICIADO = [
      makeEncuadre({ id: 'ba-77', encuadreId: null, isBlocked: true, blockedReason: 'registration_incomplete' }),
    ];

    render(<KanbanBoard stages={stages} vacancyId="vac-1" onMove={onMove} onRejectBlocked={onRejectBlocked} />);

    fireEvent.click(screen.getByTestId('reject-button'));
    expect(onRejectBlocked).not.toHaveBeenCalled();
    expect(screen.getByTestId('rejection-modal')).toBeInTheDocument();

    fireEvent.click(within(screen.getByTestId('rejection-option-worker-declined')).getByRole('radio'));
    fireEvent.click(screen.getByTestId('rejection-confirm'));

    await waitFor(() => expect(onRejectBlocked).toHaveBeenCalledWith('ba-77', 'WORKER_DECLINED'));
    expect(onMove).not.toHaveBeenCalled();
  });

  it('sem onRejectBlocked o card bloqueado não oferece Rechazar', () => {
    const stages = emptyStages();
    stages.INICIADO = [makeEncuadre({ id: 'ba-1', encuadreId: null, isBlocked: true, blockedReason: 'registration_incomplete' })];

    render(<KanbanBoard stages={stages} vacancyId="vac-1" onMove={noop} />);

    expect(screen.queryByTestId('reject-button')).not.toBeInTheDocument();
  });
});

// ── Borda vermelha do card bloqueado (spec 043, M5/E5) ───────────────────────

describe('KanbanBoard — borda vermelha só no bloqueado de verdade', () => {
  function cardWith(overrides: Record<string, unknown>) {
    const stages = emptyStages();
    stages.INICIADO = [makeEncuadre({ id: 'ba-x', encuadreId: null, isBlocked: true, ...overrides })];
    render(<KanbanBoard stages={stages} vacancyId="v" onMove={noop} />);
    return screen.getByTestId('kanban-card-ba-x');
  }

  it('bloqueado (registro incompleto): tem border-red-500', () => {
    expect(cardWith({ blockedReason: 'registration_incomplete' })).toHaveClass('border-red-500');
  });

  it('elegível ("ELEGIBLE AHORA"): NÃO tem a borda vermelha', () => {
    const card = cardWith({ blockedReason: 'eligible' });
    expect(card).not.toHaveClass('border-red-500');
    expect(card).toHaveClass('border-slate-200');
  });

  it('dispensado: NÃO tem a borda vermelha', () => {
    const card = cardWith({ blockedReason: 'registration_incomplete', isDismissed: true });
    expect(card).not.toHaveClass('border-red-500');
  });
});

// ── "Reenviar" por card (REQ-08) ───────────────────────────────────────────

describe('KanbanBoard — Reenviar', () => {
  const noopAsync = vi.fn().mockResolvedValue(null);

  it('sem onResendInvite não há botão', () => {
    const stages = emptyStages();
    stages.COMPLETED = [makeEncuadre({ id: 'c1', workerId: 'w-1', encuadreId: 'enc-1' })];
    render(<KanbanBoard stages={stages} vacancyId="v" onMove={noopAsync} />);
    expect(screen.queryByTestId('resend-button')).not.toBeInTheDocument();
  });

  it('card sem workerId ou sem encuadre não ganha o botão', () => {
    const stages = emptyStages();
    stages.COMPLETED = [
      makeEncuadre({ id: 'no-worker', workerId: null, encuadreId: 'enc-1' }),
      makeEncuadre({ id: 'no-enc', workerId: 'w-2', encuadreId: null }),
    ];
    render(<KanbanBoard stages={stages} vacancyId="v" onMove={noopAsync} onResendInvite={vi.fn()} />);
    expect(screen.queryByTestId('resend-button')).not.toBeInTheDocument();
  });

  it('clique → chama onResendInvite(workerId) e mostra "enviado"; recusa mostra o motivo', async () => {
    const stages = emptyStages();
    stages.COMPLETED = [
      makeEncuadre({ id: 'ok', workerId: 'w-ok', encuadreId: 'enc-ok', lastMessagedAt: null }),
      makeEncuadre({ id: 'blocked', workerId: 'w-bl', encuadreId: 'enc-bl' }),
    ];
    const onResendInvite = vi.fn(async (workerId: string) => (workerId === 'w-bl' ? 'Ya se le reenvió' : null));
    render(<KanbanBoard stages={stages} vacancyId="v" onMove={noopAsync} onResendInvite={onResendInvite} />);

    const buttons = screen.getAllByTestId('resend-button');
    fireEvent.click(buttons[0]);
    expect(onResendInvite).toHaveBeenCalledWith('w-ok');
    expect(await screen.findByText('admin.kanban.resendDone')).toBeInTheDocument();

    fireEvent.click(buttons[1]);
    expect(await screen.findByRole('alert')).toHaveTextContent('Ya se le reenvió');
  });

  // D200.1: o motivo vem do funil (mesma janela do 422) e chega ao card — botão desabilitado ANTES do clique.
  it('resendBlockedReason do funil desabilita o botão do card com o motivo', () => {
    const stages = emptyStages();
    stages.COMPLETED = [
      makeEncuadre({
        id: 'in-window', workerId: 'w-1', encuadreId: 'enc-1',
        lastMessagedAt: '2026-08-28T10:00:00.000Z',
        resendBlockedReason: { code: 'RESEND_COOLDOWN', until: '2026-08-29T10:00:00.000Z' },
      }),
    ];
    const onResendInvite = vi.fn();
    render(<KanbanBoard stages={stages} vacancyId="v" onMove={noopAsync} onResendInvite={onResendInvite} />);
    const btn = screen.getByTestId('resend-button');
    expect(btn).toBeDisabled();
    expect(screen.getByTestId('resend-blocked-reason')).toHaveTextContent('admin.messaging.blocked.RESEND_COOLDOWN');
    fireEvent.click(btn);
    expect(onResendInvite).not.toHaveBeenCalled();
  });
});

// ── "Rechazar" num card NÃO bloqueado (tem encuadreId) ───────────────────────

describe('KanbanBoard — "Rechazar" num card com encuadreId (não bloqueado)', () => {
  it('abre o modal de motivo e chama onMove(encuadreId, REJECTED, categoria)', () => {
    const onMove = vi.fn(async () => null);
    const stages = emptyStages();
    stages.COMPLETED = [makeEncuadre({ id: 'wja-rej', encuadreId: 'enc-rej', workerName: 'Pedro Luna' })];

    render(<KanbanBoard stages={stages} vacancyId="vac-1" onMove={onMove} />);

    fireEvent.click(screen.getByTestId('reject-button'));
    expect(onMove).not.toHaveBeenCalled();
    expect(screen.getByTestId('rejection-modal')).toBeInTheDocument();

    fireEvent.click(within(screen.getByTestId('rejection-option-worker-declined')).getByRole('radio'));
    fireEvent.click(screen.getByTestId('rejection-confirm'));

    expect(onMove).toHaveBeenCalledWith('enc-rej', 'REJECTED', 'WORKER_DECLINED', undefined);
  });
});

// ── Overlay de arrasto (card sob o cursor) ───────────────────────────────────

describe('KanbanBoard — overlay de arrasto', () => {
  it('mostra uma cópia SÓ LEITURA do card no overlay ao iniciar o arrasto (sem menu de mover)', () => {
    const stages = emptyStages();
    stages.INICIADO = [makeEncuadre({ id: 'enc-overlay', encuadreId: 'enc-overlay-real', workerName: 'Overlay Worker' })];

    render(<KanbanBoard stages={stages} vacancyId="test-vacancy" onMove={noop} />);

    expect(capturedOnDragStart).toBeTruthy();
    act(() => {
      capturedOnDragStart!({ active: { id: 'enc-overlay' } });
    });

    const overlay = screen.getByTestId('drag-overlay');
    expect(within(overlay).getByText('Overlay Worker')).toBeInTheDocument();
    // Read-only: o overlay não recebe onMoveTo/onReject/onOpenNotes.
    expect(within(overlay).queryByTestId('move-to-button')).not.toBeInTheDocument();
  });
});

// ── Cancelar os modais de papel e de agenda ──────────────────────────────────

describe('KanbanBoard — cancelar os modais de papel e de agenda', () => {
  it('cancelar o modal de papel (SELECTED) não chama onMove e fecha o modal', () => {
    const onMove = vi.fn(async () => null);
    const stages = emptyStages();
    stages.COMPLETED = [makeEncuadre({ id: 'wja-role-cancel', encuadreId: 'enc-role-cancel', workerId: 'wk-1' })];

    render(<KanbanBoard stages={stages} vacancyId="vac-1" onMove={onMove} />);

    fireEvent.click(screen.getByTestId('move-to-button'));
    fireEvent.click(screen.getByTestId('move-to-option-SELECTED'));
    expect(screen.getByTestId('role-modal')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('role-cancel'));

    expect(screen.queryByTestId('role-modal')).not.toBeInTheDocument();
    expect(onMove).not.toHaveBeenCalled();
  });
});

// ── Fechar o modal de comentários ─────────────────────────────────────────────

describe('KanbanBoard — fechar o modal de comentários', () => {
  it('fechar o ContactNotesModal remove o modal da tela', () => {
    const stages = emptyStages();
    stages.COMPLETED = [makeEncuadre({ id: 'wja-notes-close', workerId: 'wk-1', workerName: 'Marcia Costa' })];

    render(<KanbanBoard stages={stages} vacancyId="vac-77" onMove={noop} />);

    fireEvent.click(screen.getByTestId('notes-button'));
    expect(screen.getByTestId('contact-notes-modal')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('contact-notes-close'));

    expect(screen.queryByTestId('contact-notes-modal')).not.toBeInTheDocument();
  });
});


// ── REQ-09: "Invitar a reunión de presentación" na tarjeta ──────────────────────────
const { piInvite, piLast } = vi.hoisted(() => ({ piInvite: vi.fn(), piLast: vi.fn() }));
vi.mock('@infrastructure/http/AdminPresentationInviteApiService', () => ({
  AdminPresentationInviteApiService: { last: (...a: unknown[]) => piLast(...a), invite: (...a: unknown[]) => piInvite(...a) },
}));

describe('KanbanBoard — convite à reunión de presentación (REQ-09)', () => {
  const noopAsync = vi.fn().mockResolvedValue(null);
  beforeEach(() => { piLast.mockReset(); piInvite.mockReset(); piLast.mockResolvedValue({}); });

  it('sem onPresentationInvite não há botão nem consulta ao /last', () => {
    const stages = emptyStages();
    stages.INVITED = [makeEncuadre({ id: 'c1', workerId: 'w-1', encuadreId: 'enc-1' })];
    render(<KanbanBoard stages={stages} vacancyId="v" onMove={noopAsync} />);
    expect(screen.queryByTestId('presentation-invite-button')).not.toBeInTheDocument();
    expect(piLast).not.toHaveBeenCalled();
  });

  it('com o handler: busca o último convite dos workers do board (ordenado, sem nulos) e mostra na tarjeta; card sem worker não ganha botão', async () => {
    piLast.mockResolvedValue({ 'w-1': { at: '2026-08-29T15:00:00Z', by: 'Gabi' } });
    const stages = emptyStages();
    stages.INVITED = [makeEncuadre({ id: 'c1', workerId: 'w-1', encuadreId: 'enc-1' }), makeEncuadre({ id: 'c0', workerId: null, encuadreId: 'enc-0' })];
    stages.COMPLETED = [makeEncuadre({ id: 'c2', workerId: 'w-2', encuadreId: null })];
    render(<KanbanBoard stages={stages} vacancyId="v" onMove={noopAsync} onPresentationInvite={vi.fn()} />);
    await waitFor(() => expect(piLast).toHaveBeenCalledWith(['w-1', 'w-2']));
    expect(screen.getAllByTestId('presentation-invite-button')).toHaveLength(2); // w-1 e w-2 (encuadre não é exigido)
    await waitFor(() => expect(within(screen.getByTestId('kanban-card-c1')).getByTestId('presentation-invite-last').textContent).toContain('admin.presentationInvite.lastAt'));
    expect(within(screen.getByTestId('kanban-card-c2')).getByTestId('presentation-invite-last')).toHaveTextContent('admin.presentationInvite.never');
  });

  it('clique → queued mostra feedback e atualiza "último"; skipped mostra o motivo; erro mostra a mensagem; falha do /last não derruba a tela', async () => {
    piLast.mockRejectedValue(new Error('down'));
    const onPresentationInvite = vi.fn(async (workerId: string) =>
      workerId === 'w-ok' ? { status: 'queued' as const, outboxId: 'o1' } : workerId === 'w-skip' ? { status: 'skipped' as const, skipReason: 'OPT_OUT' } : Promise.reject(new Error('boom')));
    const stages = emptyStages();
    stages.INVITED = [makeEncuadre({ id: 'ok', workerId: 'w-ok', encuadreId: 'e1' }), makeEncuadre({ id: 'skip', workerId: 'w-skip', encuadreId: 'e2' }), makeEncuadre({ id: 'err', workerId: 'w-err', encuadreId: 'e3' })];
    render(<KanbanBoard stages={stages} vacancyId="v" onMove={noopAsync} onPresentationInvite={onPresentationInvite} />);
    for (const id of ['ok', 'skip', 'err']) fireEvent.click(within(screen.getByTestId(`kanban-card-${id}`)).getByTestId('presentation-invite-button'));
    await waitFor(() => expect(within(screen.getByTestId('kanban-card-ok')).getByTestId('presentation-invite-feedback')).toHaveTextContent('admin.presentationInvite.queued'));
    expect(within(screen.getByTestId('kanban-card-ok')).getByTestId('presentation-invite-last').textContent).not.toContain('never');
    await waitFor(() => expect(within(screen.getByTestId('kanban-card-skip')).getByTestId('presentation-invite-feedback')).toHaveTextContent('OPT_OUT'));
    await waitFor(() => expect(within(screen.getByTestId('kanban-card-err')).getByTestId('presentation-invite-feedback')).toHaveTextContent('boom'));
    expect(onPresentationInvite).toHaveBeenCalledWith('w-ok');
  });

  it('rejeição que não é Error cai no texto padrão de erro', async () => {
    const stages = emptyStages();
    stages.INVITED = [makeEncuadre({ id: 'err', workerId: 'w-err', encuadreId: 'e3' })];
    render(<KanbanBoard stages={stages} vacancyId="v" onMove={noopAsync} onPresentationInvite={vi.fn().mockRejectedValue('x')} />);
    fireEvent.click(screen.getByTestId('presentation-invite-button'));
    await waitFor(() => expect(screen.getByTestId('presentation-invite-feedback')).toHaveTextContent('admin.presentationInvite.error'));
  });
});

// ── D300: card ELEGIBLE e o botão "Promover" ─────────────────────────────────
//
// A ligação de ponta a ponta: o board só oferece a ação quando o backend disse
// que a pessoa passa no gate AGORA. É o que impede o botão de reaparecer para os
// cards realmente bloqueados — que era o defeito original, ao contrário.

describe('KanbanBoard — promover card elegível', () => {
  function blockedStages(overrides: Record<string, unknown> = {}) {
    const stages = emptyStages();
    stages.INICIADO = [makeEncuadre({
      id: 'ba-eligible',
      encuadreId: null,
      isBlocked: true,
      blockedReason: 'eligible',
      missingFields: [],
      attemptCount: 5,
      ...overrides,
    })];
    return stages;
  }

  it('oferece "Promover" só quando o motivo vivo é eligible', () => {
    render(
      <KanbanBoard
        stages={blockedStages()}
        vacancyId="v"
        onMove={noop}
        onPromoteBlocked={vi.fn().mockResolvedValue(null)}
      />,
    );

    const card = within(screen.getByTestId('kanban-column-INICIADO')).getByTestId('kanban-card-ba-eligible');
    expect(within(card).getByTestId('promote-button')).toBeInTheDocument();
  });

  it('NÃO oferece "Promover" a card que segue bloqueado de verdade', () => {
    render(
      <KanbanBoard
        stages={blockedStages({ blockedReason: 'registration_incomplete', missingFields: ['phone'] })}
        vacancyId="v"
        onMove={noop}
        onPromoteBlocked={vi.fn()}
      />,
    );

    const card = within(screen.getByTestId('kanban-column-INICIADO')).getByTestId('kanban-card-ba-eligible');
    expect(within(card).queryByTestId('promote-button')).toBeNull();
  });

  it('clicar chama o callback com o id da TENTATIVA (não do encuadre, que não existe)', async () => {
    const onPromoteBlocked = vi.fn().mockResolvedValue(null);
    render(
      <KanbanBoard
        stages={blockedStages()}
        vacancyId="v"
        onMove={noop}
       
       
        onPromoteBlocked={onPromoteBlocked}
      />,
    );

    fireEvent.click(screen.getByTestId('promote-button'));

    await waitFor(() => expect(onPromoteBlocked).toHaveBeenCalledWith('ba-eligible'));
  });

  it('recusa do backend vira mensagem NO CARD, e o botão volta a ser clicável', async () => {
    const onPromoteBlocked = vi.fn().mockResolvedValue('La vacante ya no admite candidaturas.');
    render(
      <KanbanBoard
        stages={blockedStages()}
        vacancyId="v"
        onMove={noop}
       
       
        onPromoteBlocked={onPromoteBlocked}
      />,
    );

    fireEvent.click(screen.getByTestId('promote-button'));

    await waitFor(() =>
      expect(screen.getByTestId('promote-message')).toHaveTextContent('La vacante ya no admite candidaturas.'),
    );
    expect(screen.getByTestId('promote-button')).toBeEnabled();
  });

  it('sem onPromoteBlocked (tela que não passa a ação) o card elegível não ganha botão', () => {
    render(
      <KanbanBoard stages={blockedStages()} vacancyId="v" onMove={noop} />,
    );

    expect(screen.queryByTestId('promote-button')).toBeNull();
  });
});

// ── 043 A3: convite à reunión de presentación não vai ao card bloqueado ──────
// O clique manda WhatsApp e nada no envio confere o cadastro. ELEGIBLE AHORA e
// card normal mantêm o convite.

describe('KanbanBoard — convite de presentación por tipo de card (043 A3)', () => {
  const onPresentationInvite = vi.fn(async (_workerId: string) => ({ status: 'queued' as const, outboxId: 'o1' }));

  function boardWith(card: ReturnType<typeof makeEncuadre>) {
    const stages = emptyStages();
    stages.INICIADO = [card];
    return render(
      <KanbanBoard stages={stages} vacancyId="v" onMove={noop} onPresentationInvite={onPresentationInvite} />,
    );
  }

  it('card BLOQUEADO (cadastro incompleto) com workerId NÃO mostra o convite', () => {
    boardWith(makeEncuadre({
      id: 'ba-inc', encuadreId: null, workerId: 'wk-1', isBlocked: true, blockedReason: 'registration_incomplete',
    }));
    expect(screen.getByTestId('kanban-card-ba-inc')).toBeInTheDocument();
    expect(screen.queryByTestId('presentation-invite-button')).toBeNull();
  });

  it('card ELEGIBLE AHORA mantém o convite', () => {
    boardWith(makeEncuadre({
      id: 'ba-el', encuadreId: null, workerId: 'wk-1', isBlocked: true, blockedReason: 'eligible',
    }));
    expect(screen.getByTestId('presentation-invite-button')).toBeInTheDocument();
  });

  it('card normal (não bloqueado) mantém o convite', () => {
    boardWith(makeEncuadre({ id: 'enc-n', workerId: 'wk-2' }));
    expect(screen.getByTestId('presentation-invite-button')).toBeInTheDocument();
  });
});

// ── spec 131 BO-12 — coluna Bloqueados: Invitar e Reenviar desabilitados, com motivo ──
// Os dois botões mandam WhatsApp real; o card da coluna Bloqueados não tem `isBlocked` (vem de
// stages.BLOQUEADO), então hoje o tabuleiro os deixa ativos. "Mover a…" e "Rechazar" ficam.

describe('KanbanBoard — Bloqueados sem Invitar/Reenviar (spec 131)', () => {
  const onResendInvite = vi.fn(async () => null);
  const onPresentationInvite = vi.fn(async (_workerId: string) => ({ status: 'queued' as const, outboxId: 'o1' }));
  const reasonOf = (el: HTMLElement) => `${el.getAttribute('title') ?? ''} ${el.getAttribute('aria-label') ?? ''} ${el.textContent ?? ''}`;

  function board(column: 'BLOQUEADO' | 'COMPLETED') {
    const stages = emptyStages();
    stages[column] = [makeEncuadre({ id: 'w131', workerId: 'w-131', encuadreId: 'enc-131' })];
    return render(
      <KanbanBoard stages={stages} vacancyId="v" onMove={noop} onResendInvite={onResendInvite} onPresentationInvite={onPresentationInvite} />,
    );
  }

  it('(5) card em Bloqueados: Invitar e Reenviar desabilitados com o motivo "Registro incompleto"', () => {
    board('BLOQUEADO');
    const invite = screen.getByTestId('presentation-invite-button');
    const resend = screen.getByTestId('resend-button');
    expect(invite).toBeDisabled();
    expect(resend).toBeDisabled();
    expect(reasonOf(invite)).toContain('admin.kanban.blockedActionReason');
    expect(reasonOf(resend)).toContain('admin.kanban.blockedActionReason');
    fireEvent.click(invite);
    fireEvent.click(resend);
    expect(onPresentationInvite).not.toHaveBeenCalled();
    expect(onResendInvite).not.toHaveBeenCalled();
  });

  it('controle verde: o mesmo card fora de Bloqueados mantém os dois botões ativos', () => {
    board('COMPLETED');
    expect(screen.getByTestId('presentation-invite-button')).toBeEnabled();
    expect(screen.getByTestId('resend-button')).toBeEnabled();
  });
});
