import type { PoolClient } from 'pg';

export interface RsvpParticipantRow {
  participant_id: string;
  event_id: string;
  worker_id: string;
  calendar_event_id: string;
  host_email: string;
  email: string | null;
  worker_response: 'confirmed' | 'declined' | null;
  calendar_rsvp_seen: string | null;
}

/**
 * Leitura/gravação do cursor anti-eco (spec 119 §9.2/§9.6). Traz TODAS as participações do evento (inclusive liberadas): evento
 * cancelado/iniciado só atualiza o cursor, e quem recusa a resposta é o `RespondToEnquadre`. `FOR UPDATE` serializa com o PUT do app.
 */
export class CalendarRsvpRepository {
  async lockParticipantsByCalendarEvents(client: PoolClient, calendarEventIds: string[]): Promise<RsvpParticipantRow[]> {
    if (calendarEventIds.length === 0) return [];
    const { rows } = await client.query<RsvpParticipantRow>(
      `SELECT ep.id AS participant_id, ev.id AS event_id, ep.worker_id, ev.calendar_event_id, ev.host_email, w.email,
              ep.worker_response, ep.calendar_rsvp_seen
         FROM enquadre_events ev
         JOIN enquadre_event_participants ep ON ep.event_id = ev.id
         JOIN workers w ON w.id = ep.worker_id
        WHERE ev.calendar_event_id = ANY($1::text[])
        ORDER BY ep.created_at, ep.id
          FOR UPDATE OF ep`,
      [calendarEventIds],
    );
    return rows;
  }

  async setSeen(client: PoolClient, participantId: string, seen: string): Promise<void> {
    await client.query(`UPDATE enquadre_event_participants SET calendar_rsvp_seen = $2 WHERE id = $1`, [participantId, seen]);
  }

  /** Um lock por agenda: duas leituras da mesma agenda se enfileiram (webhook × job). Sessão, liberado no `finally`. */
  async lockCalendar(client: PoolClient, calendarId: string): Promise<void> {
    await client.query(`SELECT pg_advisory_lock(hashtextextended($1, 0))`, [`enquadre-rsvp:${calendarId}`]);
  }

  async unlockCalendar(client: PoolClient, calendarId: string): Promise<void> {
    await client.query(`SELECT pg_advisory_unlock(hashtextextended($1, 0))`, [`enquadre-rsvp:${calendarId}`]);
  }
}
