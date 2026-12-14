/**
 * PatientWritePort — a ÚNICA porta de escrita nas tabelas do dono `patient` para quem mora FORA do módulo `case`
 * (DEC fase 3a, T301; `architecture/ownership.json`). O SQL das escritas vive no adaptador (`PatientWritePg`); quem chama
 * (matching, integration, diagnosis) só diz a intenção.
 *
 * DF-9: transação que toca tabelas de dois donos NÃO é quebrada. Toda operação recebe o EXECUTOR corrente (`ex`: o pool ou o
 * client da transação aberta pelo chamador) e roda nele — o chamador mantém BEGIN..COMMIT, sem saga nem outbox.
 */

/** O que o `Pool` e o `PoolClient` do `pg` têm em comum para as escritas daqui. */
export interface PatientWriteExecutor {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  query(text: string, values?: any[]): Promise<{ rows: any[]; rowCount: number | null }>;
}

export type SummaryFastFinalState = 'fired' | 'gave_up' | 'cancelled';

export interface AdmissionEventWrite {
  appointmentId: string;
  kind: string;
  outcome?: string | null;
  reason?: string | null;
  ref?: Record<string, unknown> | null;
  traceId: string | null;
}

export interface AdmissionMessageWriteRow {
  id: string;
  appointment_id: string;
  kind: string;
  attempt: number;
  status: string;
  twilio_sid: string | null;
}

export interface TactiqLinkTokenInput {
  email: string;
  uid: string;
  tokenEncrypted: string;
  clientId: string | null;
  now: Date;
}

export interface AnaCarePatientDocumentWriteRow {
  id: string;
  ana_care_patient_id: string;
  document_number: string;
  document_type: string | null;
  registered_by: string;
  created_at: string;
  updated_at: string;
}

/** `admission_appointments`: a reserva da reunião de admissão e seu estado. */
export interface AdmissionAppointmentWrites {
  create(
    input: {
      patientId: string; country: string; hostEmail: string; hostDisplayName: string | null; slotStartISO: string;
      slotEndISO: string; admissionCode: string; createdVia: 'site' | 'panel'; createdByUid: string | null;
    },
    ex: PatientWriteExecutor,
  ): Promise<string>;
  attachCalendarRefs(id: string, calendarEventId: string, meetLink: string, ex: PatientWriteExecutor): Promise<void>;
  /** `booked → cancelled` atômico; devolve a linha reivindicada ou `null` (quem perde a corrida). */
  cancelBooked(
    input: { appointmentId: string; patientId: string; actorUid: string },
    ex: PatientWriteExecutor,
  ): Promise<{ country: string; calendar_event_id: string | null; reminder_task_name: string | null } | null>;
  /** `booked` sem evento → `calendar_failed`; `true` se compensou. */
  releaseWithoutEvent(id: string, ex: PatientWriteExecutor): Promise<boolean>;
  setReminderTaskName(id: string, taskName: string, ex: PatientWriteExecutor): Promise<void>;
  setImportWaiting(id: string, ex: PatientWriteExecutor): Promise<void>;
  setImportState(id: string, state: string, countAttempt: boolean, ex: PatientWriteExecutor): Promise<void>;
  saveSpace(id: string, spaceName: string, ex: PatientWriteExecutor): Promise<void>;
  markConferenceStarted(id: string, startedAt: Date, seenAt: Date, ex: PatientWriteExecutor): Promise<void>;
  markConferenceEnded(id: string, endedAt: Date, seenAt: Date, ex: PatientWriteExecutor): Promise<void>;
  markConferenceEndedEarly(id: string, endedAt: Date, seenAt: Date, ex: PatientWriteExecutor): Promise<void>;
  markBlocked(id: string, ex: PatientWriteExecutor): Promise<void>;
  markNoShow(id: string, ex: PatientWriteExecutor): Promise<void>;
  armSummaryTrigger(id: string, ex: PatientWriteExecutor): Promise<void>;
  reopenConference(id: string, cancelTrigger: boolean, ex: PatientWriteExecutor): Promise<void>;
  claimSummaryRead(id: string, now: Date, ex: PatientWriteExecutor): Promise<void>;
  releaseSummaryRead(id: string, previous: Date | null, ex: PatientWriteExecutor): Promise<void>;
  recordSummaryRead(id: string, count: number | null, ex: PatientWriteExecutor): Promise<void>;
  finishSummary(
    id: string, state: SummaryFastFinalState, read: { count: number | null } | undefined, ex: PatientWriteExecutor,
  ): Promise<void>;
}

/** `admission_messages`: mensagens da admissão (claim atômico + estado de entrega). */
export interface AdmissionMessageWrites {
  claim(
    input: { appointmentId: string; kind: string; attempt: number; requestedByUid: string | null },
    ex: PatientWriteExecutor,
  ): Promise<string | null>;
  setStatus(id: string, status: string, twilioSid: string | null, ex: PatientWriteExecutor): Promise<void>;
  /** Callback da Twilio: nunca regride entregue/lida. Devolve a linha ou `null`. */
  applyDeliveryStatus(twilioSid: string, status: string, ex: PatientWriteExecutor): Promise<AdmissionMessageWriteRow | null>;
  cancelClaimed(appointmentId: string, ex: PatientWriteExecutor): Promise<void>;
}

/** `admission_events`: a trilha append-only. */
export interface AdmissionEventWrites {
  append(event: AdmissionEventWrite, ex: PatientWriteExecutor): Promise<void>;
  /** Libera o ensaio pago (uma liberação vigente por reunião); `true` se inseriu. */
  releasePaidRehearsal(
    input: { appointmentId: string; kind: string; refJson: string; traceId: string | null; nowISO: string },
    ex: PatientWriteExecutor,
  ): Promise<boolean>;
  /** Evento de transição da extensão do Chrome (por e-mail do host). */
  appendChromeTransition(
    event: { email: string; kind: string; outcome: string; reportAt: Date | null; at: Date },
    ex: PatientWriteExecutor,
  ): Promise<void>;
  /** Evento `tactiq_link.*` (por e-mail do host). */
  appendTactiqLink(
    event: { email: string; kind: string; outcome?: string | null; reason?: string | null; at: Date; ref?: Record<string, unknown> | null },
    ex: PatientWriteExecutor,
  ): Promise<void>;
}

/** `admission_chrome_reports`. */
export interface AdmissionChromeReportWrites {
  upsert(
    input: { email: string; state: string; reportAt: Date | null; conclusive: string | null; now: Date },
    ex: PatientWriteExecutor,
  ): Promise<void>;
}

/** `tactiq_links`, `tactiq_link_secrets`, `tactiq_oauth_states`. */
export interface TactiqWrites {
  upsertLinked(input: TactiqLinkTokenInput, ex: PatientWriteExecutor): Promise<void>;
  insertBrokenFromRejection(input: TactiqLinkTokenInput, ex: PatientWriteExecutor): Promise<boolean>;
  rotateToken(email: string, tokenEncrypted: string, ex: PatientWriteExecutor): Promise<void>;
  rotateTokenIfUnchanged(linkId: string, oldEncrypted: string, newEncrypted: string, ex: PatientWriteExecutor): Promise<boolean>;
  reactivate(linkId: string, now: Date, ex: PatientWriteExecutor): Promise<boolean>;
  recordCheck(email: string, outcome: string, now: Date, ex: PatientWriteExecutor): Promise<void>;
  degrade(email: string, to: string, outcome: string, now: Date, ex: PatientWriteExecutor): Promise<boolean>;
  claimNotification(email: string, reason: string, ex: PatientWriteExecutor): Promise<boolean>;
  insertOAuthState(
    input: { stateHash: string; uid: string; email: string; verifierEncrypted: string; expiresAt: Date; now: Date },
    ex: PatientWriteExecutor,
  ): Promise<void>;
  consumeOAuthState(
    stateHash: string, now: Date, ex: PatientWriteExecutor,
  ): Promise<{ firebase_uid: string; host_email: string; code_verifier_encrypted: string } | null>;
}

export interface PatientWritePort {
  admissionAppointments: AdmissionAppointmentWrites;
  admissionMessages: AdmissionMessageWrites;
  admissionEvents: AdmissionEventWrites;
  admissionChromeReports: AdmissionChromeReportWrites;
  tactiq: TactiqWrites;
  /** `patient_addresses` criado fora de `case` (sync do ClickUp, revisão de endereço da vaga). Devolve o id. */
  insertPatientAddressClickupSync(
    input: { patientId: string; addressFormatted: string; addressRaw: string | null; lat: number | null; lng: number | null },
    ex: PatientWriteExecutor,
  ): Promise<string>;
  insertPatientAddressAdminReview(
    input: { patientId: string; addressFormatted: string; addressRaw: string | null; lat: number | null; lng: number | null },
    ex: PatientWriteExecutor,
  ): Promise<string>;
  /** `coordinators`: acha ou cria pelo nome. */
  findOrCreateCoordinatorId(name: string, ex: PatientWriteExecutor): Promise<string>;
  /**
   * Criação de vaga por PDF: grava `diagnosis`/`dependency_level` do paciente + uma linha de auditoria por campo, no client
   * da transação do chamador (que também insere a vaga e a auditoria dela — DF-9).
   */
  applyVacancyCreatePatientOverrides(
    patient: { id: string; diagnosis: string | null; dependency_level: string | null },
    update: { pathology_types?: unknown; dependency_level?: unknown },
    ex: PatientWriteExecutor,
  ): Promise<void>;
  /** `patient_source_label_rejections`: rótulo sem mapeamento (grava o rótulo) ou ilegível (nunca grava valor). */
  recordSourceLabelRejection(
    input: { patientId: string; fieldName: string; rawLabel: string | null; reason: 'unmapped' | 'unreadable'; source: string },
    ex: PatientWriteExecutor,
  ): Promise<void>;
  insertAnaCarePatientDocument(
    input: { anaCarePatientId: string; documentNumber: string; documentType: string | null; registeredBy: string },
    ex: PatientWriteExecutor,
  ): Promise<AnaCarePatientDocumentWriteRow>;
}
