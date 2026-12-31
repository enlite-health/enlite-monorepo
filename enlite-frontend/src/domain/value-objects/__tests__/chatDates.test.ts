import { describe, expect, it } from 'vitest';
import { clockTime, dayOf, listTime, startsNewDay } from '../chatDates';

/** Built from local parts, so the expectations hold in any time zone. */
const at = (month: number, day: number, hour = 12, minute = 0, year = 2026) => new Date(year, month - 1, day, hour, minute);
const iso = (...args: Parameters<typeof at>) => at(...args).toISOString();
const now = at(12, 30, 10); // a Wednesday

describe('chatDates', () => {
  it('shows the list time by how old the message is', () => {
    expect(listTime(iso(12, 30, 9, 5), now, 'es-AR')).toBe('09:05');
    expect(listTime(iso(12, 30, 0, 0), now, 'es-AR')).toBe('00:00');
    expect(listTime(iso(12, 29, 23, 59), now, 'es-AR')).toBe('yesterday');
    expect(listTime(iso(12, 28), now, 'es-AR')).toBe('lun');
    expect(listTime(iso(12, 24), now, 'es-AR')).toBe('jue');
    expect(listTime(iso(12, 23), now, 'es-AR')).toBe('23/12');
  });

  it('shows the clock of the reader, whatever the day', () => {
    expect(clockTime(iso(12, 23, 22, 32), 'es-AR')).toBe('22:32');
    expect(clockTime(iso(12, 30, 0, 0), 'pt-BR')).toBe('00:00');
  });

  it('names the day of the timeline separator', () => {
    expect(dayOf(iso(12, 30, 0, 1), now, 'es-AR')).toBe('today');
    expect(dayOf(iso(12, 29), now, 'es-AR')).toBe('yesterday');
    expect(dayOf(iso(12, 28), now, 'es-AR')).toBe('lunes');
    expect(dayOf(iso(12, 24), now, 'pt-BR')).toBe('quinta-feira');
    expect(dayOf(iso(12, 23), now, 'es-AR')).toBe('23/12/2026');
  });

  it('treats a clock slightly ahead as today', () => {
    expect(dayOf(iso(12, 31, 0, 5), now, 'es-AR')).toBe('today');
  });

  it('starts a new day on the first message and when the calendar day changes', () => {
    expect(startsNewDay(null, iso(12, 30))).toBe(true);
    expect(startsNewDay(iso(12, 30, 0, 0), iso(12, 30, 23, 59))).toBe(false);
    expect(startsNewDay(iso(12, 29, 23, 59), iso(12, 30, 0, 0))).toBe(true);
    expect(startsNewDay(iso(12, 30, 12, 0, 2025), iso(12, 30))).toBe(true);
  });
});
