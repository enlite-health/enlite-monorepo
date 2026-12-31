/** Dates of the chat screens, in the time zone of the browser. `'today'`/`'yesterday'` are translated by the screen. */

/** Calendar days between the two instants; a clock slightly ahead counts as today. */
function daysAgo(date: Date, now: Date): number {
  const midnight = (d: Date) => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
  return Math.max(0, Math.round((midnight(now) - midnight(date)) / 86_400_000));
}

const format = (date: Date, locale: string, options: Intl.DateTimeFormatOptions) =>
  // Chat dates follow the browser's zone (spec 134 §D.1); the house formatter is fixed at -03 and the domain cannot import it.
  // eslint-disable-next-line no-restricted-syntax
  new Intl.DateTimeFormat(locale, options).format(date);

export function listTime(iso: string, now: Date, locale: string): string {
  const date = new Date(iso);
  const days = daysAgo(date, now);
  if (days === 0) return format(date, locale, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  if (days === 1) return 'yesterday';
  if (days <= 6) return format(date, locale, { weekday: 'short' });
  return format(date, locale, { day: '2-digit', month: '2-digit' });
}

export function dayOf(iso: string, now: Date, locale: string): string {
  const date = new Date(iso);
  const days = daysAgo(date, now);
  if (days === 0) return 'today';
  if (days === 1) return 'yesterday';
  if (days <= 6) return format(date, locale, { weekday: 'long' });
  return format(date, locale, { day: '2-digit', month: '2-digit', year: 'numeric' });
}

export function startsNewDay(previousIso: string | null, iso: string): boolean {
  return previousIso === null || new Date(previousIso).toDateString() !== new Date(iso).toDateString();
}
