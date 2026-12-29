import type { Pool, PoolClient } from 'pg';
import { withActorContext } from '@shared/database/actorContext';
import { logger } from '@shared/logging';
import { EnquadreEventRepository, type GuestRow, type UpcomingGuestRow } from '../infrastructure/EnquadreEventRepository';
import type { CalendarRsvpEvent } from '../infrastructure/GoogleCalendarWatchGateway';
import { ADMISSION_COUNTRY_CODES } from '../domain/admissionCountries';
import {
  assertGuestsAllowed,
  enquadreCalendarIdEnvName,
  EnquadreGuestNotAllowedError,
  parseGuestPolicy,
  type EnquadreEnv,
} from '../domain/enquadreCalendarConfig';
import { mergeAttendees } from '../domain/mergeAttendees';
import { desiredGuestEmails } from './EnquadreEventMutations';
import { hasValidEmail, type EnquadreEventServiceDeps } from './EnquadreEventService';
import type { ImportRsvpsGateway } from './ImportCalendarRsvps';

export interface ReconcileResult {
  corrected: number;
  skipped: number;
  /** Events whose correction threw; the others still ran. */
  failed: number;
}

export interface ReconcileEnquadreGuestsDeps {
  db: Pool;
  gateway: ImportRsvpsGateway;
  calendar: Pick<EnquadreEventServiceDeps['calendar'], 'setEventAttendees'>;
  env: EnquadreEnv;
  impersonateEmail: string;
  repo?: EnquadreEventRepository;
  now?: () => Date;
}

export class IncompleteGuestReadError extends Error {
  constructor() {
    super('participant without worker row: incomplete guest read');
    this.name = 'IncompleteGuestReadError';
  }
}

/** A participant whose worker did not come back (row level security) would be dropped from the invite: write nothing. */
function assertCompleteRead(rows: ReadonlyArray<{ participant_id: string | null; worker_found: boolean }>): void {
  if (rows.some((r) => r.participant_id && !r.worker_found)) throw new IncompleteGuestReadError();
}

const norm = (email: string) => email.trim().toLowerCase();

/**
 * ReconcileEnquadreGuests (spec 140 DF-11) — hourly correction, us → Google: every upcoming open enquadre whose guest set differs
 * from host + active participants is rewritten through the SAME `setEventAttendees` as the screen, under the event row lock and
 * from a re-read of the participants, so a recruiter acting at the same moment is never undone. No connection is held during the
 * listing. Never logs e-mail or name: counts only.
 */
export class ReconcileEnquadreGuests {
  private readonly repo: EnquadreEventRepository;
  private readonly now: () => Date;

  constructor(private readonly deps: ReconcileEnquadreGuestsDeps) {
    this.repo = deps.repo ?? new EnquadreEventRepository();
    this.now = deps.now ?? (() => new Date());
  }

  async execute(calendarId: string): Promise<ReconcileResult> {
    const out: ReconcileResult = { corrected: 0, skipped: 0, failed: 0 };
    const now = this.now();
    const countries = ADMISSION_COUNTRY_CODES.filter((c) => this.deps.env[enquadreCalendarIdEnvName(c)]?.trim() === calendarId);
    const rows = await withActorContext(this.deps.db, (c) => this.repo.listUpcomingGuests(c, now, countries));
    assertCompleteRead(rows);
    const byEvent = new Map<string, UpcomingGuestRow[]>();
    for (const r of rows) byEvent.set(r.event_id, [...(byEvent.get(r.event_id) ?? []), r]);
    if (byEvent.size === 0) return out;

    const { events } = await this.deps.gateway.listEvents({ calendarId, timeMin: now });
    const inGoogle = new Map(events.map((e) => [e.id, e]));
    let untouchable = 0;
    for (const guestRows of byEvent.values()) {
      const event = guestRows[0];
      const google = inGoogle.get(event.calendar_event_id);
      if (!google || google.status === 'cancelled' || google.attendeesOmitted) {
        untouchable++;
        continue;
      }
      if (!mergeAttendees(google.attendees, desiredGuestEmails(event.host_email, guestRows)).changed) continue;
      try {
        const written = await withActorContext(this.deps.db, (c) => this.correct(c, calendarId, event, google));
        out[written ? 'corrected' : 'skipped']++;
      } catch (err) {
        out.failed++;
        logger.error({ errorName: err instanceof Error ? err.name : 'unknown' }, 'enquadre.guest_reconcile_event_failed');
      }
    }
    if (untouchable > 0) logger.warn({ count: untouchable }, 'enquadre.guest_reconcile_not_writable_in_google');
    out.skipped += untouchable;
    logger.info({ ...out }, 'enquadre.guest_reconcile');
    return out;
  }

  /** One event, inside its transaction: lock as the recruiter mutations do, re-read, then write the complete list. */
  private async correct(client: PoolClient, calendarId: string, event: UpcomingGuestRow, google: CalendarRsvpEvent): Promise<boolean> {
    const locked = await this.repo.lockEvent(client, event.job_posting_id, event.event_id);
    if (!locked || locked.status !== 'open' || locked.starts_at <= this.now()) return false;
    const rows = await this.repo.listActiveGuests(client, locked.id);
    assertCompleteRead(rows);
    if (!this.mayInvite(rows, google)) return false;
    await this.deps.calendar.setEventAttendees(
      calendarId,
      event.calendar_event_id,
      this.deps.impersonateEmail,
      desiredGuestEmails(locked.host_email, rows),
    );
    return true;
  }

  /** The screen's validation: every participant with a valid e-mail, and whoever is new to Google allowed by the guest policy. */
  private mayInvite(rows: GuestRow[], google: CalendarRsvpEvent): boolean {
    const invalid = rows.filter((r) => !hasValidEmail(r.email)).length;
    if (invalid > 0) {
      logger.warn({ invalid }, 'enquadre.guest_reconcile_invalid_email');
      return false;
    }
    const invited = new Set(google.attendees.map((a) => norm(a.email ?? '')));
    const fresh = rows.map((r) => (r.email as string).trim()).filter((e) => !invited.has(norm(e)));
    try {
      if (fresh.length > 0) assertGuestsAllowed(parseGuestPolicy(this.deps.env), fresh);
      return true;
    } catch (err) {
      if (!(err instanceof EnquadreGuestNotAllowedError)) throw err;
      logger.warn({ refused: err.refusedCount }, 'enquadre.guest_reconcile_refused_by_policy');
      return false;
    }
  }
}
