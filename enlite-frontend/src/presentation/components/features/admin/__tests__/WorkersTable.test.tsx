/**
 * WorkersTable.test.tsx — a coluna de ação por linha (REQ-09: convite à reunión de presentación):
 * ausente sem renderAction; presente com cabeçalho; clique na ação não abre o perfil.
 */
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { WorkersTable, type WorkerRow } from '../WorkersTable';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (k: string) => k, i18n: { language: 'es' } }) }));

const row = (id: string): WorkerRow => ({ id, name: `W ${id}`, email: `${id}@x`, casesCount: 0, documentsComplete: false, documentsStatus: 'PENDING', createdAt: '2026-08-29T00:00:00Z', platform: null } as unknown as WorkerRow);

describe('WorkersTable', () => {
  it('sem renderAction: sem coluna de ações; vazio ocupa as colunas certas', () => {
    render(<WorkersTable workers={[]} />);
    expect(screen.queryByText('admin.workers.table.actions')).toBeNull();
    expect(screen.getByText('admin.workers.noWorkers')).toBeInTheDocument();
  });

  it('com renderAction: cabeçalho "ações", célula por linha, e o clique na ação NÃO dispara onRowClick', () => {
    const onRowClick = vi.fn(); const onAction = vi.fn();
    render(<WorkersTable workers={[row('a'), row('b')]} onRowClick={onRowClick} renderAction={(r) => <button data-testid={`act-${r.id}`} onClick={() => onAction(r.id)}>go</button>} />);
    expect(screen.getByText('admin.workers.table.actions')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('act-b'));
    expect(onAction).toHaveBeenCalledWith('b');
    expect(onRowClick).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('W a'));
    expect(onRowClick).toHaveBeenCalledWith('a');
  });

  it('vazio com renderAction: colSpan cobre a coluna extra', () => {
    render(<WorkersTable workers={[]} renderAction={() => null} />);
    const cell = screen.getByText('admin.workers.noWorkers').closest('td');
    // 8 = eye + 6 columns (name, cases, registration, documents, date, platform) + actions; spec 131 added "registration"
    expect(cell?.getAttribute('colspan')).toBe('8');
  });

  // ── Checkbox "Mostrar desactivados" (D-2026-09-28) — badge na coluna Documentación ──

  it('status="DISABLED" → badge "Desactivado", NÃO o DocsStatusBadge de documentação', () => {
    const disabled = { ...row('d'), status: 'DISABLED', documentsComplete: true, documentsStatus: 'approved' };
    render(<WorkersTable workers={[disabled]} />);
    expect(screen.getByTestId('worker-row-d-deactivated-badge')).toBeInTheDocument();
    expect(screen.getByText('admin.workers.statusBadge.deactivated')).toBeInTheDocument();
    // O badge de documentação (verde/vermelho) some — desativado não é "accionable".
    // `documentsComplete: true` faria o DocsStatusBadge renderizar a chave `complete`.
    expect(screen.queryByText('admin.workers.docsStatus.complete')).toBeNull();
  });

  it('status ausente/REGISTERED/INCOMPLETE_REGISTER → sem o badge "Desactivado"', () => {
    const registered = { ...row('r'), status: 'REGISTERED' };
    render(<WorkersTable workers={[registered]} />);
    expect(screen.queryByTestId('worker-row-r-deactivated-badge')).toBeNull();
    expect(screen.queryByText('admin.workers.statusBadge.deactivated')).toBeNull();
  });
});

describe('WorkersTable — worker sem e-mail (spec 040 T4.0)', () => {
  it('email nulo → "—" sob o nome, nunca o texto "null"', () => {
    const semEmail = { ...row('n'), email: null } as unknown as WorkerRow;
    render(<WorkersTable workers={[semEmail]} />);
    const cell = screen.getByText('W n').closest('div') as HTMLElement;
    expect(cell).toHaveTextContent('—');
    expect(cell).not.toHaveTextContent('null');
  });
});

// ── spec 131 BO-10 / D-E — coluna "Registro" e Documentación honesta ─────────
// Fase 0: vermelho até a T305. O rótulo de cada pendência vem da molécula MissingFieldsBadges
// (chave `admin.blockedAttempts.missingField.<token>`); `null`/ausente → `registrationUnverified`.

describe('WorkersTable — coluna "Registro" (spec 131)', () => {
  const rowEl = (name: string) => screen.getByText(name).closest('tr') as HTMLElement;
  const withFields = (id: string, extra: Record<string, unknown>) => ({ ...row(id), ...extra }) as unknown as WorkerRow;

  it('(1) REGISTERED com pendências: a linha mostra o rótulo de cada pendência', () => {
    render(<WorkersTable workers={[withFields('m', { status: 'REGISTERED', missingFields: ['worker_service_area_unlocated', 'profession'] })]} />);
    const text = rowEl('W m').textContent ?? '';
    expect(text).toContain('admin.blockedAttempts.missingField.worker_service_area_unlocated');
    expect(text).toContain('admin.blockedAttempts.missingField.profession');
  });

  it('(2) REGISTERED com documentsComplete=true mas documento pendente: "Documentación" NÃO é verde', () => {
    // O back manda documentsComplete = (status === 'REGISTERED'); o status do documento é quem manda.
    render(<WorkersTable workers={[withFields('d', { status: 'REGISTERED', documentsComplete: true, documentsStatus: 'pending', missingFields: [] })]} />);
    expect(screen.queryByText('admin.workers.docsStatus.complete')).toBeNull();
    expect(screen.getByText('admin.workers.docsStatus.pending')).toBeInTheDocument();
  });

  it('(3) missingFields ausente em linha não DISABLED: "No se pudo verificar", nunca "—" nem vazio', () => {
    render(<WorkersTable workers={[withFields('u', { status: 'REGISTERED' })]} />);
    expect(rowEl('W u')).toHaveTextContent('admin.workerDetail.registrationUnverified');
  });

  it('controle verde: missingFields=[] não mostra "No se pudo verificar"', () => {
    render(<WorkersTable workers={[withFields('c', { status: 'REGISTERED', missingFields: [] })]} />);
    expect(rowEl('W c')).not.toHaveTextContent('admin.workerDetail.registrationUnverified');
  });

  it('controle verde: DISABLED não calcula (D-E) — sem "No se pudo verificar" mesmo sem missingFields', () => {
    render(<WorkersTable workers={[withFields('x', { status: 'DISABLED' })]} />);
    expect(rowEl('W x')).not.toHaveTextContent('admin.workerDetail.registrationUnverified');
  });
});
