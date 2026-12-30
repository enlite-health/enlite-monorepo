import type { PoolClient } from 'pg';

export interface RsvpParticipantRow {
  participant_id: string;
  event_id: string;
  worker_id: string;
  calendar_event_id: string;
  host_email: string;
  email: string | null;
  calendar_rsvp_seen: string | null;
}

/**
 * The last response state seen on Google (anti-echo, spec 119 §9.2/§9.6). Brings EVERY participation of an upcoming event (released
 * ones too): a cancelled enquadre only moves the seen state, and `RespondToEnquadre` is who refuses the answer.
 */
export class CalendarRsvpRepository {
  /** Ordered by participant id: two concurrent imports write (and row-lock) in the same order. */
  async listUpcomingParticipants(client: PoolClient, now: Date): Promise<RsvpParticipantRow[]> {
    const { rows } = await client.query<RsvpParticipantRow>(
      `SELECT ep.id AS participant_id, ev.id AS event_id, ep.worker_id, ev.calendar_event_id, ev.host_email, w.email,
              ep.calendar_rsvp_seen
         FROM enquadre_events ev
         JOIN enquadre_event_participants ep ON ep.event_id = ev.id
         JOIN workers w ON w.id = ep.worker_id
        WHERE ev.starts_at > $1 AND ev.calendar_event_id IS NOT NULL
        ORDER BY ep.id`,
      [now],
    );
    return rows;
  }

  /**
   * Writes the seen state only if it is still the one read before the Google call; `null` = another reading already passed.
   * The returned `worker_response` is the current one, and the row stays locked until the transaction ends.
   */
  async moveSeen(
    client: PoolClient,
    participantId: string,
    from: string | null,
    to: string,
  ): Promise<{ worker_response: 'confirmed' | 'declined' | null } | null> {
    const { rows } = await client.query<{ worker_response: 'confirmed' | 'declined' | null }>(
      `UPDATE enquadre_event_participants SET calendar_rsvp_seen = $3
        WHERE id = $1 AND calendar_rsvp_seen IS NOT DISTINCT FROM $2
        RETURNING worker_response`,
      [participantId, from, to],
    );
    return rows[0] ?? null;
  }
}
