import type {
  AdmissionAppointmentWrites,
  AdmissionChromeReportWrites,
  AdmissionEventWrites,
  AdmissionMessageWrites,
} from '../application/ports/PatientWritePort';

/**
 * Escritas de `admission_appointments`, `admission_messages`, `admission_events` e `admission_chrome_reports` (dono `patient`).
 * O SQL veio, sem mudança, dos repositórios de matching (T301); o executor é sempre o do chamador (DF-9).
 */
export const admissionAppointmentWrites: AdmissionAppointmentWrites = {
  async create(input, ex) {
    const res = await ex.query(
      `INSERT INTO admission_appointments
         (patient_id, country, host_email, host_display_name, slot_start, slot_end, status,
          admission_code, created_via, created_by_uid)
       VALUES ($1, $2, $3, $4, $5, $6, 'booked', $7, $8, $9)
       RETURNING id`,
      [
        input.patientId,
        input.country,
        input.hostEmail,
        input.hostDisplayName,
        input.slotStartISO,
        input.slotEndISO,
        input.admissionCode,
        input.createdVia,
        input.createdByUid,
      ],
    );
    return res.rows[0].id;
  },

  async attachCalendarRefs(id, calendarEventId, meetLink, ex) {
    await ex.query(
      `UPDATE admission_appointments
          SET calendar_event_id = $2, meet_link = $3, updated_at = NOW()
        WHERE id = $1`,
      [id, calendarEventId, meetLink],
    );
  },

  async cancelBooked({ appointmentId, patientId, actorUid }, ex) {
    const claimed = await ex.query(
      `UPDATE admission_appointments
          SET status = 'cancelled', cancelled_at = now(), cancelled_by_uid = $3, updated_at = now()
        WHERE id = $1 AND patient_id = $2 AND status = 'booked'
        RETURNING country, calendar_event_id, reminder_task_name`,
      [appointmentId, patientId, actorUid],
    );
    return claimed.rows[0] ?? null;
  },

  async releaseWithoutEvent(id, ex) {
    const res = await ex.query(
      `UPDATE admission_appointments SET status = 'calendar_failed', updated_at = now()
        WHERE id = $1 AND status = 'booked' AND calendar_event_id IS NULL`,
      [id],
    );
    return res.rowCount !== 0;
  },

  async setReminderTaskName(id, taskName, ex) {
    await ex.query(
      `UPDATE admission_appointments
          SET reminder_task_name = $2, updated_at = NOW()
        WHERE id = $1`,
      [id, taskName],
    );
  },

  async setImportWaiting(id, ex) {
    await ex.query(`UPDATE admission_appointments SET import_status = 'waiting', updated_at = NOW() WHERE id = $1`, [id]);
  },

  async setImportState(id, state, countAttempt, ex) {
    await ex.query(
      `UPDATE admission_appointments
          SET import_status = $2, import_attempts = import_attempts + $3, updated_at = NOW()
        WHERE id = $1`,
      [id, state, countAttempt ? 1 : 0],
    );
  },

  async saveSpace(id, spaceName, ex) {
    await ex.query(`UPDATE admission_appointments SET meet_space_name = $2, updated_at = NOW() WHERE id = $1`, [id, spaceName]);
  },

  async markConferenceStarted(id, startedAt, seenAt, ex) {
    await ex.query(
      `UPDATE admission_appointments SET conference_started_at = LEAST(COALESCE(conference_started_at, $2), $2),
              conference_start_seen_at = COALESCE(conference_start_seen_at, $3), updated_at = NOW() WHERE id = $1`,
      [id, startedAt, seenAt],
    );
  },

  async markConferenceEnded(id, endedAt, seenAt, ex) {
    await ex.query(
      `UPDATE admission_appointments SET conference_ended_at = $2, conference_end_seen_at = $3, import_status = 'pending', updated_at = NOW() WHERE id = $1`,
      [id, endedAt, seenAt],
    );
  },

  async markConferenceEndedEarly(id, endedAt, seenAt, ex) {
    await ex.query(
      `UPDATE admission_appointments SET conference_ended_at = $2, conference_end_seen_at = $3, updated_at = NOW() WHERE id = $1`,
      [id, endedAt, seenAt],
    );
  },

  async markBlocked(id, ex) {
    await ex.query(`UPDATE admission_appointments SET import_status = 'blocked', updated_at = NOW() WHERE id = $1`, [id]);
  },

  async markNoShow(id, ex) {
    await ex.query(
      `UPDATE admission_appointments SET status = 'no_show', import_status = 'no_show', updated_at = NOW() WHERE id = $1`,
      [id],
    );
  },

  async armSummaryTrigger(id, ex) {
    await ex.query(
      `UPDATE admission_appointments SET summary_fast_state = 'armed', summary_fast_last_count = NULL, summary_fast_last_read_at = NULL, updated_at = NOW() WHERE id = $1`,
      [id],
    );
  },

  async reopenConference(id, cancelTrigger, ex) {
    await ex.query(
      `UPDATE admission_appointments
          SET conference_ended_at = NULL, conference_end_seen_at = NULL,
              import_status = CASE WHEN import_status = 'pending' THEN NULL ELSE import_status END,
              summary_fast_state = CASE WHEN $2::boolean THEN 'cancelled' ELSE summary_fast_state END,
              updated_at = NOW()
        WHERE id = $1`,
      [id, cancelTrigger],
    );
  },

  async claimSummaryRead(id, now, ex) {
    await ex.query(`UPDATE admission_appointments SET summary_fast_last_read_at = $2, updated_at = NOW() WHERE id = $1`, [id, now]);
  },

  async releaseSummaryRead(id, previous, ex) {
    await ex.query(`UPDATE admission_appointments SET summary_fast_last_read_at = $2, updated_at = NOW() WHERE id = $1`, [id, previous]);
  },

  async recordSummaryRead(id, count, ex) {
    await ex.query(
      `UPDATE admission_appointments SET summary_fast_reads = COALESCE(summary_fast_reads, 0) + 1, summary_fast_last_count = $2, updated_at = NOW() WHERE id = $1`,
      [id, count],
    );
  },

  async finishSummary(id, state, read, ex) {
    await ex.query(
      `UPDATE admission_appointments
          SET summary_fast_state = $2,
              summary_fast_reads = COALESCE(summary_fast_reads, 0) + $3::int,
              summary_fast_last_count = CASE WHEN $3::int = 1 THEN $4::int ELSE summary_fast_last_count END,
              updated_at = NOW()
        WHERE id = $1`,
      [id, state, read ? 1 : 0, read?.count ?? null],
    );
  },
};

export const admissionMessageWrites: AdmissionMessageWrites = {
  async claim(input, ex) {
    const res = await ex.query(
      `INSERT INTO admission_messages (appointment_id, kind, attempt, requested_by_uid)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (appointment_id, kind, attempt) DO NOTHING
       RETURNING id`,
      [input.appointmentId, input.kind, input.attempt, input.requestedByUid ?? null],
    );
    return res.rows[0]?.id ?? null;
  },

  async setStatus(id, status, twilioSid, ex) {
    await ex.query(
      `UPDATE admission_messages
          SET status = $2, twilio_sid = COALESCE($3, twilio_sid), updated_at = now()
        WHERE id = $1`,
      [id, status, twilioSid ?? null],
    );
  },

  async applyDeliveryStatus(twilioSid, status, ex) {
    // Callbacks da Twilio chegam fora de ordem: entregue/lida nunca regride para enviada/falha.
    const res = await ex.query(
      `UPDATE admission_messages
          SET status = $2::text, updated_at = now()
        WHERE twilio_sid = $1
          AND status IS DISTINCT FROM $2::text
          AND CASE $2::text
                WHEN 'sent' THEN status IN ('claimed')
                WHEN 'read' THEN TRUE
                ELSE status NOT IN ('delivered', 'read')
              END
      RETURNING id, appointment_id, kind, attempt, status, twilio_sid`,
      [twilioSid, status],
    );
    return res.rows[0] ?? null;
  },

  async cancelClaimed(appointmentId, ex) {
    await ex.query(
      `UPDATE admission_messages SET status = 'cancelled', updated_at = now()
        WHERE appointment_id = $1 AND status = 'claimed'`,
      [appointmentId],
    );
  },
};

export const admissionEventWrites: AdmissionEventWrites = {
  async append(event, ex) {
    await ex.query(
      `INSERT INTO admission_events (appointment_id, kind, outcome, reason, ref, trace_id)
       VALUES ($1, $2, $3, $4, $5::jsonb, $6)`,
      [
        event.appointmentId,
        event.kind,
        event.outcome ?? null,
        event.reason ?? null,
        event.ref ? JSON.stringify(event.ref) : null,
        event.traceId,
      ],
    );
  },

  async releasePaidRehearsal({ appointmentId, kind, refJson, traceId, nowISO }, ex) {
    // `kind` entra como literal no SQL (como já entrava: constante do chamador); a trava impede que vire canal de injeção.
    if (!/^[a-z_.]+$/.test(kind)) throw new Error('releasePaidRehearsal: kind inválido');
    const inserted = await ex.query(
      `INSERT INTO admission_events (appointment_id, kind, outcome, ref, trace_id)
       SELECT $1, '${kind}', 'released', $2::jsonb, $3
        WHERE NOT EXISTS (SELECT 1 FROM admission_events e
                           WHERE e.appointment_id = $1 AND e.kind = '${kind}'
                             AND (e.ref->>'expiresAt')::timestamptz > $4::timestamptz)
       RETURNING id`,
      [appointmentId, refJson, traceId, nowISO],
    );
    return inserted.rows.length > 0;
  },

  async appendChromeTransition(event, ex) {
    await ex.query(
      `INSERT INTO admission_events (host_email, kind, outcome, ref, at) VALUES (lower($1), $2, $3, $4::jsonb, $5)`,
      [event.email, event.kind, event.outcome, JSON.stringify({ reportAt: event.reportAt ? event.reportAt.toISOString() : null }), event.at],
    );
  },

  async appendTactiqLink(event, ex) {
    const ref = event.ref && Object.keys(event.ref).length > 0 ? JSON.stringify(event.ref) : null;
    await ex.query(
      `INSERT INTO admission_events (host_email, kind, outcome, reason, at, ref) VALUES (lower($1), $2, $3, $4, $5, $6::jsonb)`,
      [event.email, event.kind, event.outcome ?? null, event.reason ?? null, event.at, ref],
    );
  },
};

export const admissionChromeReportWrites: AdmissionChromeReportWrites = {
  async upsert(input, ex) {
    await ex.query(
      `INSERT INTO admission_chrome_reports (host_email, state, report_at, conclusive_state, state_changed_at, checked_at)
       VALUES (lower($1), $2, $3, $4, $5, $5)
       ON CONFLICT (lower(host_email)) DO UPDATE SET
         state = EXCLUDED.state,
         report_at = EXCLUDED.report_at,
         conclusive_state = COALESCE(EXCLUDED.conclusive_state, admission_chrome_reports.conclusive_state),
         state_changed_at = CASE WHEN admission_chrome_reports.state IS DISTINCT FROM EXCLUDED.state
                                 THEN EXCLUDED.state_changed_at ELSE admission_chrome_reports.state_changed_at END,
         checked_at = EXCLUDED.checked_at`,
      [input.email, input.state, input.reportAt, input.conclusive, input.now],
    );
  },
};
