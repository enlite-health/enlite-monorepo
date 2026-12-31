import { describe, expect, it } from 'vitest';
import type { RosterParticipant } from '@domain/repositories/ParticipantReader';
import { firstNameOf, participantOf, patientNameOf, shiftParts, teamAvatarInitials } from '../chatNames';

const ES = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'];
const PT = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];

const participant = (account: string | null, name: string): RosterParticipant => ({
  account,
  role: 'member',
  name,
  redacted: false,
  shifts: [],
});

describe('patientNameOf (team title)', () => {
  it('gives the name when it may be shown', () => {
    expect(patientNameOf({ patientName: 'canario prueba', patientNameRedacted: false })).toBe('canario prueba');
  });

  it('gives nothing when redacted, even if a name came', () => {
    expect(patientNameOf({ patientName: 'Canario Prueba', patientNameRedacted: true })).toBeNull();
  });

  it('gives nothing for a record without a name', () => {
    expect(patientNameOf({ patientName: null, patientNameRedacted: false })).toBeNull();
    expect(patientNameOf({ patientName: '  ', patientNameRedacted: false })).toBeNull();
  });
});

describe('teamAvatarInitials', () => {
  it('leaves the initials to the avatar when there is a patient name', () => {
    expect(teamAvatarInitials('Canario Prueba', 1001)).toBeUndefined();
  });

  it('forces the last two case digits without a name', () => {
    expect(teamAvatarInitials(null, 1042)).toBe('42');
    expect(teamAvatarInitials(null, null)).toBe('');
  });
});

describe('firstNameOf', () => {
  it('takes the first word', () => {
    expect(firstNameOf('  canario de prueba ')).toBe('canario');
    expect(firstNameOf(null)).toBeNull();
  });
});

describe('participantOf', () => {
  const roster = { patientId: null, participants: [participant(null, 'Canario Uno'), participant('usr1', 'Canario Dos')] };

  it('joins by engine account, and someone who never joined matches none', () => {
    expect(participantOf(roster, 'usr1')?.name).toBe('Canario Dos');
    expect(participantOf(roster, 'usr2')).toBeNull();
    expect(participantOf(undefined, 'usr1')).toBeNull();
    expect(roster.participants).toHaveLength(2);
  });
});

describe('shiftParts', () => {
  const shift = { weekdays: [1, 3, 5], start: '08:00', end: '16:00' };

  it('lists the weekdays in the locale and drops zero minutes', () => {
    expect(shiftParts(shift, ES, 'es')).toEqual({ days: 'lun, mié y vie', start: '08', end: '16' });
    expect(shiftParts(shift, PT, 'pt-BR')).toEqual({ days: 'seg, qua e sex', start: '08', end: '16' });
  });

  it('keeps minutes that are not zero', () => {
    expect(shiftParts({ weekdays: [0], start: '08:30', end: '16:45' }, ES, 'es')).toEqual({ days: 'dom', start: '08:30', end: '16:45' });
  });
});
