/// <reference lib="es2021.intl" />
import type { PatientCaseLabel } from '../repositories/CaseLabelReader';
import type { Roster, RosterParticipant, RosterShift } from '../repositories/ParticipantReader';
import { teamInitials } from './chatInbox';

/** The patient name a team may be titled with; `null` = title it by the case number. */
export function patientNameOf(label: Pick<PatientCaseLabel, 'patientName' | 'patientNameRedacted'>): string | null {
  return label.patientNameRedacted ? null : label.patientName?.trim() || null;
}

/** Initials to force on the team avatar: none with a patient name (the avatar derives them from it). */
export function teamAvatarInitials(patientName: string | null, caseNumber: number | null): string | undefined {
  return patientName ? undefined : teamInitials(caseNumber);
}

export function firstNameOf(name: string | null): string | null {
  return name?.trim().split(/\s+/)[0] || null;
}

/** Who wrote with this engine account. Someone without an account matches none. */
export function participantOf(roster: Roster | undefined, account: string): RosterParticipant | null {
  return roster?.participants.find((p) => p.account === account) ?? null;
}

/** The pieces of "lun, mié y vie 08 a 16"; the words around them belong to i18n. */
export function shiftParts(
  { weekdays, start, end }: RosterShift,
  /** Short weekday names, Sunday first. */
  weekdayNames: readonly string[],
  locale: string,
): { days: string; start: string; end: string } {
  const hour = (time: string) => time.replace(/:00$/, '');
  return {
    days: new Intl.ListFormat(locale).format(weekdays.map((day) => weekdayNames[day])),
    start: hour(start),
    end: hour(end),
  };
}
