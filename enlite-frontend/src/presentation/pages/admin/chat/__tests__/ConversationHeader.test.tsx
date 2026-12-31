import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import i18next from 'i18next';
import { MemoryRouter } from 'react-router-dom';
import type { Roster, RosterParticipant } from '@domain/repositories/ParticipantReader';
import { expectNoRawEnumLeaks } from '../../../../../test/rawEnumLeakGuard';
import { ConversationHeader } from '../ConversationHeader';
import { ConversationInfoPanel } from '../ConversationInfoPanel';
import { ConversationNotice } from '../ConversationNotice';
import { conversation, initI18n } from './chatHarness';

const TEAM = conversation('a', {
  participants: [
    { account: 'me', role: 'staff' },
    { account: 'w1', role: 'member' },
    { account: 'w2', role: 'member' },
    { account: 's1', role: 'staff' },
    { account: 'luz', role: 'bot' },
  ],
});

const person = (over: Partial<RosterParticipant>): RosterParticipant => ({
  account: null, role: 'member', name: null, redacted: false, shifts: [], ...over,
});

const ROSTER: Roster = {
  patientId: 'p-1',
  participants: [
    person({ account: 'me', role: 'staff', name: 'canario operadora' }),
    person({ account: 'w1', name: 'canario prueba', shifts: [{ weekdays: [1, 3, 5], start: '08:00', end: '16:00' }] }),
    person({ redacted: true }),
    person({ account: 'luz', role: 'bot', name: 'Luz' }),
  ],
};

const header = (props: Partial<Parameters<typeof ConversationHeader>[0]> = {}) =>
  render(
    <ConversationHeader
      conversation={TEAM} caseNumber={1001} infoOpen={false}
      onToggleInfo={() => undefined} onBack={() => undefined} {...props}
    />,
  );

const panel = (props: Partial<Parameters<typeof ConversationInfoPanel>[0]> = {}) =>
  render(
    <MemoryRouter>
      <ConversationInfoPanel conversation={TEAM} caseNumber={1001} onClose={() => undefined} {...props} />
    </MemoryRouter>,
  );

const masked = (element: HTMLElement) => element.closest('[data-clarity-mask="True"]');

beforeAll(initI18n);
beforeEach(() => i18next.changeLanguage('es'));

describe('ConversationHeader', () => {
  it('without a roster: case title, case digits and the count of the others by role', () => {
    const { container } = header();
    expect(screen.getByRole('heading')).toHaveTextContent('Equipo · Caso EN1001');
    expect(screen.getByTestId('person-avatar')).toHaveTextContent('01');
    expect(screen.getByTestId('chat-header-subtitle')).toHaveTextContent('2 prestadores, 1 de coordinación, Luz y vos');
    expect(screen.getByTestId('chat-header-channel')).toHaveTextContent('App');
    expectNoRawEnumLeaks(container);
  });

  it('titles a case without number', () => {
    header({ caseNumber: null });
    expect(screen.getByRole('heading')).toHaveTextContent('Equipo · Caso sin número');
  });

  it('with names: patient title and initials, first names, everything masked', () => {
    header({ patientName: 'canario paciente', roster: ROSTER });
    const title = screen.getByRole('heading');
    const subtitle = screen.getByTestId('chat-header-subtitle');
    expect(title).toHaveTextContent('Equipo · canario paciente');
    expect(screen.getByTestId('person-avatar')).toHaveTextContent('CP');
    expect(subtitle).toHaveTextContent('canario, Prestador, Luz y vos');
    expect(within(subtitle).getByText('canario')).toHaveClass('capitalize');
    for (const element of [title, subtitle, screen.getByTestId('person-avatar')]) expect(masked(element)).not.toBeNull();
  });

  it('with the panel open the subtitle only counts the members', () => {
    header({ infoOpen: true, patientName: 'canario paciente', roster: ROSTER });
    expect(screen.getByTestId('chat-header-subtitle')).toHaveTextContent('4 miembros');
  });

  it('the info button tells whether the panel is open and toggles it', () => {
    const onToggleInfo = vi.fn();
    header({ infoOpen: true, onToggleInfo });
    const button = screen.getByRole('button', { name: 'Información' });
    expect(button).toHaveAttribute('aria-expanded', 'true');
    fireEvent.click(button);
    expect(onToggleInfo).toHaveBeenCalledOnce();
  });
});

describe('ConversationInfoPanel', () => {
  it('lists the members with role and shift, marks me and links the patient file', () => {
    const onClose = vi.fn();
    const { container } = panel({ patientName: 'canario paciente', roster: ROSTER, onClose });
    expect(screen.getByRole('link', { name: 'Ver ficha del paciente' })).toHaveAttribute('href', '/admin/patients/p-1');
    expect(screen.getByText('Miembros · 4')).toBeInTheDocument();
    expect(screen.getByText('Equipo por paciente')).toBeInTheDocument();
    const [me, provider, redacted, bot] = screen.getAllByRole('listitem');
    expect(me).toHaveTextContent('canario operadora');
    expect(within(me).getByText('vos')).toBeInTheDocument();
    expect(within(provider).getByText('canario prueba')).toHaveClass('capitalize');
    expect(provider).toHaveTextContent('Prestador · lun, mié y vie 08 a 16');
    expect(within(provider).queryByText('vos')).not.toBeInTheDocument();
    expect(within(redacted).getAllByText('Prestador')).toHaveLength(1);
    expect(within(bot).getAllByText('Luz')).toHaveLength(1);
    expect(masked(within(provider).getByText('canario prueba'))).not.toBeNull();
    expect(masked(screen.getByText('Equipo · canario paciente'))).not.toBeNull();
    expectNoRawEnumLeaks(container);
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar' }));
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('words the shift in Portuguese', async () => {
    await i18next.changeLanguage('pt-BR');
    panel({ roster: ROSTER });
    expect(screen.getAllByRole('listitem')[1]).toHaveTextContent('Prestador · seg, qua e sex 08 às 16');
  });

  it('without a roster: members by role label and no patient file', () => {
    panel();
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
    expect(screen.getByText('Miembros · 5')).toBeInTheDocument();
    expect(screen.getAllByRole('listitem')[1]).toHaveTextContent('Prestador');
  });
});

describe('ConversationNotice', () => {
  it('keeps both texts', () => {
    render(<ConversationNotice withBot />);
    const notice = screen.getByTestId('chat-notice');
    expect(notice).toHaveTextContent('Solo horarios, documentos y dudas del turno.');
    expect(notice).toHaveTextContent('participa Luz');
  });
});
