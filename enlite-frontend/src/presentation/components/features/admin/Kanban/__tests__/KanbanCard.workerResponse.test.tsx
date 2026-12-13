import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { KanbanCard } from '../KanbanCard';
import { cardProps, type FunnelCard } from '../kanbanCardProps';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k: string) => k }),
}));

const base = {
  id: 'c-1', workerId: 'w-1', workerName: 'Ficticio 01', workerPhone: null, occupation: null, workZone: null, matchScore: null,
  talentumStatus: null, rejectionReasonCategory: null, interviewDate: null, interviewTime: null,
};
const startsAt = '2026-12-20T15:00:00.000Z';
const KEY = 'admin.vacancyDetail.enquadre.kanban.workerResponse';

describe('KanbanCard — tag da resposta do prestador à convocação (spec 119, RF-6)', () => {
  it('confirmed mostra a tag de confirmou', () => {
    render(<KanbanCard {...base} stage="INVITED" convocation={{ startsAt, workerResponse: 'confirmed' }} />);
    expect(screen.getByTestId('worker-response-badge').textContent).toBe(`${KEY}.confirmed`);
  });

  it('declined mostra a tag de não pode', () => {
    render(<KanbanCard {...base} stage="INVITED" convocation={{ startsAt, workerResponse: 'declined' }} />);
    expect(screen.getByTestId('worker-response-badge').textContent).toBe(`${KEY}.declined`);
  });

  it('sem resposta (null) mostra só Convocado, sem tag', () => {
    render(<KanbanCard {...base} stage="INVITED" convocation={{ startsAt, workerResponse: null }} />);
    expect(screen.getByTestId('convocation-badge')).toBeInTheDocument();
    expect(screen.queryByTestId('worker-response-badge')).not.toBeInTheDocument();
  });

  it('cardProps repassa workerResponse ao card', () => {
    const enc = { ...base, convocation: { startsAt, workerResponse: 'declined' } } as unknown as FunnelCard;
    expect(cardProps(enc, 'INVITED').convocation).toEqual({ startsAt, workerResponse: 'declined' });
  });
});
