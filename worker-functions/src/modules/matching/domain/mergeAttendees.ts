/** A calendar guest as the provider returned it; fields we do not know about travel with it. */
export interface CalendarGuest {
  email?: string;
  [field: string]: unknown;
}

/** How two guest e-mails are compared. */
export const emailKey = (email: string): string => email.trim().toLowerCase();

/**
 * The guest list to write so that exactly `desiredEmails` are invited (spec 140, DF-2/DF-4). Whoever stays keeps the whole
 * record (that is where the RSVP lives), whoever enters goes with the e-mail only, whoever is not desired leaves.
 * `changed` is false when the set of guests already is the desired one.
 */
export function mergeAttendees(
  current: readonly CalendarGuest[],
  desiredEmails: readonly string[],
): { attendees: CalendarGuest[]; changed: boolean } {
  const byKey = new Map(current.flatMap((guest) => (guest.email ? [[emailKey(guest.email), guest] as const] : [])));
  const desired = new Map(desiredEmails.map((email) => [emailKey(email), email.trim()]));
  desired.delete('');
  const attendees = [...desired].map(([key, email]) => byKey.get(key) ?? { email });
  const changed = attendees.length !== current.length || [...desired.keys()].some((key) => !byKey.has(key));
  return { attendees, changed };
}
