/**
 * KanbanCard.reguaSignal.test.tsx — sinal do recrutador da régua de comunicação no card (spec 123, DF-14/DF-25):
 * chip + ações; não move coluna; não carrega contato; i18n es + pt-BR para todo kind e toda ação.
 * A prova da rota SEM mock é a T065; aqui o callback é espião.
 */
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { KanbanCard } from '../KanbanCard';
import { REGUA_SIGNAL_ACTIONS, REGUA_SIGNAL_KINDS } from '@domain/entities/ReguaSignal';
import es from '@infrastructure/i18n/locales/es.json';
import ptBR from '@infrastructure/i18n/locales/pt-BR.json';

// i18n mock — devolve a chave, para asserir o caminho exato
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k: string) => k }),
}));

const base = {
  id: 'c-1', workerId: 'w-1', workerName: 'Ficticia 01 QA', workerPhone: '+5400000000', occupation: null, workZone: null, matchScore: null,
  talentumStatus: null, rejectionReasonCategory: null, interviewDate: null, interviewTime: null, stage: 'INITIATED',
};
const K = 'admin.kanban.reguaSignal';

describe('KanbanCard — sinal do recrutador da régua (DF-14)', () => {
  it('(a) sem sinais não mostra chip nem ação', () => {
    render(<KanbanCard {...base} />);
    expect(screen.queryByTestId('regua-signal-s-1')).not.toBeInTheDocument();
    render(<KanbanCard {...base} id="c-2" reguaSignals={{ signals: [] }} />);
    expect(screen.queryByTestId('regua-signal-s-1')).not.toBeInTheDocument();
  });

  it('(b) CALL_PROFILE: chip "ligar" e as ações Ligação feita + Encerrar; clique chama o callback com a resolução e não propaga', () => {
    const onResolve = vi.fn().mockResolvedValue(undefined);
    const parent = vi.fn();
    render(
      <div onClick={parent}>
        <KanbanCard {...base} reguaSignals={{ signals: [{ id: 's-1', kind: 'CALL_PROFILE' }], onResolve }} />
      </div>,
    );
    expect(screen.getByTestId('regua-signal-chip-s-1').textContent).toBe(`${K}.kind.CALL_PROFILE`);
    expect(screen.getByTestId('regua-signal-action-s-1-CALL_DONE').textContent).toBe(`${K}.action.CALL_DONE`);
    expect(screen.getByTestId('regua-signal-action-s-1-DISMISSED').textContent).toBe(`${K}.action.DISMISSED`);
    expect(screen.queryByTestId('regua-signal-action-s-1-APPROVED')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('regua-signal-action-s-1-CALL_DONE'));
    expect(onResolve).toHaveBeenCalledWith('s-1', 'CALL_DONE');
    expect(parent).not.toHaveBeenCalled();
  });

  it('(c) VALIDATE_SHIFTS oferece "Aprovar para encuadre"; o kind sem ligação não oferece "Ligação feita"', () => {
    render(<KanbanCard {...base} reguaSignals={{ signals: [{ id: 's-2', kind: 'VALIDATE_SHIFTS' }], onResolve: vi.fn() }} />);
    expect(screen.getByTestId('regua-signal-action-s-2-APPROVED').textContent).toBe(`${K}.action.APPROVED`);
    expect(screen.queryByTestId('regua-signal-action-s-2-CALL_DONE')).not.toBeInTheDocument();
  });

  it('(d) BLOCKED_PRESCREENING e MANUAL_OUT_OF_RADIUS só oferecem Encerrar', () => {
    render(
      <KanbanCard
        {...base}
        reguaSignals={{ signals: [{ id: 's-3', kind: 'BLOCKED_PRESCREENING' }, { id: 's-4', kind: 'MANUAL_OUT_OF_RADIUS' }], onResolve: vi.fn() }}
      />,
    );
    for (const id of ['s-3', 's-4']) {
      expect(screen.getByTestId(`regua-signal-action-${id}-DISMISSED`)).toBeInTheDocument();
      expect(screen.queryByTestId(`regua-signal-action-${id}-CALL_DONE`)).not.toBeInTheDocument();
      expect(screen.queryByTestId(`regua-signal-action-${id}-APPROVED`)).not.toBeInTheDocument();
    }
  });

  it('(e) sinal não move coluna e não expõe o telefone no chip (DF-14, DF-25)', () => {
    render(<KanbanCard {...base} reguaSignals={{ signals: [{ id: 's-1', kind: 'CALL_PROFILE' }], onResolve: vi.fn() }} />);
    expect(screen.getByTestId('kanban-card-c-1')).toHaveAttribute('data-stage', 'INITIATED');
    expect(screen.getByTestId('regua-signal-s-1').textContent).not.toContain('5400000000');
  });

  it('(f) enquanto resolve o botão fica desabilitado; se falhar, mostra o erro e reabilita', async () => {
    let reject: (e: Error) => void = () => undefined;
    const onResolve = vi.fn().mockReturnValue(new Promise<void>((_, rej) => { reject = rej; }));
    render(<KanbanCard {...base} reguaSignals={{ signals: [{ id: 's-1', kind: 'CALL_PROFILE' }], onResolve }} />);
    fireEvent.click(screen.getByTestId('regua-signal-action-s-1-CALL_DONE'));
    expect(screen.getByTestId('regua-signal-action-s-1-CALL_DONE')).toBeDisabled();
    expect(screen.getByTestId('regua-signal-action-s-1-DISMISSED')).toBeDisabled();
    reject(new Error('boom'));
    await waitFor(() => expect(screen.getByTestId('regua-signal-error-s-1').textContent).toBe(`${K}.error`));
    expect(screen.getByTestId('regua-signal-action-s-1-CALL_DONE')).not.toBeDisabled();
  });

  it('(g) sem onResolveReguaSignal o chip aparece e não há botões', () => {
    render(<KanbanCard {...base} reguaSignals={{ signals: [{ id: 's-1', kind: 'CALL_PROFILE' }] }} />);
    expect(screen.getByTestId('regua-signal-chip-s-1')).toBeInTheDocument();
    expect(screen.queryByTestId('regua-signal-action-s-1-CALL_DONE')).not.toBeInTheDocument();
  });
});

describe('i18n do sinal da régua — es + pt-BR, todo kind e toda ação', () => {
  const get = (tree: unknown, path: string): unknown =>
    path.split('.').reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined), tree);

  it.each([['es', es], ['pt-BR', ptBR]])('%s tem texto para cada kind, ação e o erro', (_l, tree) => {
    for (const kind of REGUA_SIGNAL_KINDS) expect(typeof get(tree, `admin.kanban.reguaSignal.kind.${kind}`)).toBe('string');
    for (const a of ['CALL_DONE', 'APPROVED', 'DISMISSED']) expect(typeof get(tree, `admin.kanban.reguaSignal.action.${a}`)).toBe('string');
    expect(typeof get(tree, 'admin.kanban.reguaSignal.error')).toBe('string');
  });

  it('os rótulos das ações da fonte (DF-14) estão literais em pt-BR', () => {
    expect(get(ptBR, 'admin.kanban.reguaSignal.action.CALL_DONE')).toBe('Ligação feita');
    expect(get(ptBR, 'admin.kanban.reguaSignal.action.APPROVED')).toBe('Aprovar para encuadre');
    expect(get(ptBR, 'admin.kanban.reguaSignal.action.DISMISSED')).toBe('Encerrar');
  });

  it('toda ação do mapa existe como resolução conhecida', () => {
    for (const kind of REGUA_SIGNAL_KINDS) {
      expect(REGUA_SIGNAL_ACTIONS[kind].length).toBeGreaterThan(0);
      expect(REGUA_SIGNAL_ACTIONS[kind]).toContain('DISMISSED');
    }
  });
});
