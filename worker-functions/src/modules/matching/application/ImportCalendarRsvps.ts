import type { Pool } from 'pg';
import { withActorContext } from '@shared/database/actorContext';
import { logger } from '@shared/logging';
import { CalendarRsvpRepository } from '../infrastructure/CalendarRsvpRepository';
import type { CalendarEventsPage } from '../infrastructure/GoogleCalendarWatchGateway';
import { RespondToEnquadre, type EnquadreResponse } from './MyEnquadresUseCases';

/** Só `accepted`/`declined` viram resposta (DF-11); `needsAction` e `tentative` só movem o cursor. */
const GOOGLE_TO_RESPONSE: Record<string, EnquadreResponse | undefined> = { accepted: 'confirmed', declined: 'declined' };
const KNOWN_STATUS = new Set(['needsAction', 'accepted', 'declined', 'tentative']);

export interface ImportRsvpsGateway {
  listEvents(input: { calendarId: string; timeMin: Date }): Promise<CalendarEventsPage>;
}

export interface ImportResult {
  applied: number;
  seenOnly: number;
}

const MAX_PASSES = 3;

/** Another writer kept moving `calendar_rsvp_seen` between the reads and the writes of every pass. */
export class CalendarRsvpConflictError extends Error {
  override readonly name = 'CalendarRsvpConflictError';
  constructor() {
    super(`calendar RSVP import still conflicting after ${MAX_PASSES} passes`);
  }
}

const norm = (e: string | null | undefined) => (e ?? '').trim().toLowerCase();

/**
 * ImportCalendarRsvps (spec 119 §9.6; spec 140 DF-5, DF-6, DF-9) — Google → us. Every run reads the whole calendar from now on and,
 * for each guest who is a participant, applies `accepted`/`declined` through the SAME `RespondToEnquadre` as the app, ONLY when the
 * Google status CHANGED from `calendar_rsvp_seen` (anti-echo). First reading (NULL): baseline; it becomes a response only if there
 * is none yet. No database connection is held during the Google call. A conditional write that loses means this reading may be the
 * newer one, so the whole import is read again (at most `MAX_PASSES`). Never logs e-mail, name or event body: counts only.
 */
export class ImportCalendarRsvps {
  constructor(
    private readonly pool: Pool,
    private readonly gateway: ImportRsvpsGateway,
    private readonly rsvps = new CalendarRsvpRepository(),
    private readonly respond = new RespondToEnquadre(pool),
    private readonly now: () => Date = () => new Date(),
  ) {}

  async execute(calendarId: string): Promise<ImportResult> {
    const counts: ImportResult = { applied: 0, seenOnly: 0 };
    let conflicted = true;
    for (let pass = 1; conflicted && pass <= MAX_PASSES; pass++) conflicted = await this.importOnce(calendarId, counts);
    logger.info({ msg: 'enquadre.calendar_rsvp_import', ...counts });
    if (conflicted) throw new CalendarRsvpConflictError();
    return counts;
  }

  /** One full pass, adding to `counts`; `true` when at least one conditional write lost. */
  private async importOnce(calendarId: string, counts: ImportResult): Promise<boolean> {
    const now = this.now();
    const rows = await withActorContext(this.pool, (c) => this.rsvps.listUpcomingParticipants(c, now));
    const { events } = await this.gateway.listEvents({ calendarId, timeMin: now });

    const byEvent = new Map(events.map((e) => [e.id, e]));
    const changes = rows.flatMap((row) => {
      const ev = byEvent.get(row.calendar_event_id);
      const me = norm(row.email);
      if (!ev || !me || me === norm(row.host_email)) return [];
      const status = ev.attendees.find((a) => norm(a.email) === me)?.responseStatus;
      if (!status || !KNOWN_STATUS.has(status) || status === row.calendar_rsvp_seen) return []; // absent, unknown or unchanged
      return [{ row, status, cancelled: ev.status === 'cancelled' }];
    });

    let conflicted = false;
    // One short transaction per participant: a batch would hold many row locks, in an order that can deadlock with a cancellation.
    for (const { row, status, cancelled } of changes) {
      const outcome = await withActorContext(this.pool, async (c) => {
        const current = await this.rsvps.moveSeen(c, row.participant_id, row.calendar_rsvp_seen, status);
        if (!current) return null; // someone else moved it since the database read: write nothing, read again
        const target = GOOGLE_TO_RESPONSE[status];
        const firstRead = row.calendar_rsvp_seen === null;
        const wants = target && !cancelled && (!firstRead || current.worker_response === null);
        const res = wants ? await this.respond.executeFromGoogle(c, row.worker_id, row.event_id, target) : null;
        return res?.ok ? 'applied' : 'seenOnly';
      });
      if (outcome) counts[outcome]++;
      else conflicted = true;
    }
    return conflicted;
  }
}
