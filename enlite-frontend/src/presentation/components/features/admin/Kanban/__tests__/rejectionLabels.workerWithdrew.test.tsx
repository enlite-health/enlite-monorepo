/** T047 — rótulo do selo de desistência da prestadora (WORKER_WITHDREW), molde de KanbanCard.test.tsx (TALENTUM_EXPIRED). */
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { KanbanCard } from '../KanbanCard';
import esJson from '@infrastructure/i18n/locales/es.json';
import ptBRJson from '@infrastructure/i18n/locales/pt-BR.json';
import { REJECTION_REASON_OPTIONS } from '@domain/entities/MoveReason';
import type { RejectionReasonCategory } from '@domain/entities/Vacancy';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@presentation/components/atoms/Text', () => ({
  Text: ({ children, ...props }: { children: React.ReactNode; [k: string]: unknown }) => <span {...props}>{children}</span>,
}));
vi.mock('lucide-react', () => ({
  CalendarClock: (p: Record<string, unknown>) => <svg {...p} />,
  MapPin: (p: Record<string, unknown>) => <svg {...p} />,
  MessageSquare: (p: Record<string, unknown>) => <svg {...p} />,
  Send: (p: Record<string, unknown>) => <svg {...p} />,
  Phone: (p: Record<string, unknown>) => <svg {...p} />,
  Star: (p: Record<string, unknown>) => <svg {...p} />,
  Hand: (p: Record<string, unknown>) => <svg {...p} />,
}));

const defaultProps = {
  id: 'enc-1',
  workerId: null as string | null,
  workerName: 'Ana Martínez',
  workerPhone: '5491155551234',
  occupation: 'Acompañante Terapéutico',
  workZone: 'Palermo',
  matchScore: 92,
  talentumStatus: null as string | null,
  rejectionReasonCategory: null as string | null,
  interviewDate: null as string | null,
  interviewTime: null as string | null,
  stage: 'COMPLETED',
};

describe('rótulo WORKER_WITHDREW no card', () => {
  it('WORKER_WITHDREW resolve a chave admin.kanban.rejectionLabels.WORKER_WITHDREW no selo do card', () => {
    const category: RejectionReasonCategory = 'WORKER_WITHDREW';
    render(<KanbanCard {...defaultProps} rejectionReasonCategory={category} />);
    expect(screen.getByTestId('rejection-badge')).toHaveTextContent('admin.kanban.rejectionLabels.WORKER_WITHDREW');
  });

  it("es diz 'Abandonó la postulación' e pt-BR diz 'Desistiu da postulação'", () => {
    expect(esJson.admin.kanban.rejectionLabels.WORKER_WITHDREW).toBe('Abandonó la postulación');
    expect(ptBRJson.admin.kanban.rejectionLabels.WORKER_WITHDREW).toBe('Desistiu da postulação');
  });

  it('WORKER_WITHDREW não está em REJECTION_REASON_OPTIONS (lista humana, mesmo precedente de TALENTUM_EXPIRED)', () => {
    expect((REJECTION_REASON_OPTIONS as readonly string[]).includes('WORKER_WITHDREW')).toBe(false);
  });
});
