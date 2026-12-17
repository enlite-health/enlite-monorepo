import type { Pool } from 'pg';
import { getRequiredColumns } from '../../worker/application/workerDocumentPolicy';
import { optedOutExistsSql } from '../../../shared/database/messagingOptOutFilter';
import type { ReguaContextFacts, ReguaFactsReader, ReguaRecipient } from '../application/ports';

const DEFAULT_TZ = 'America/Argentina/Buenos_Aires';

/** Fatos do worker e da vaga lidos do Postgres (spec 123 DF-3, DF-10, DF-13, DF-16, SUP-20). Nada é logado. */
export class PgReguaFactsReader implements ReguaFactsReader {
  constructor(private readonly pool: Pool) {}

  async recipient(workerId: string): Promise<ReguaRecipient | null> {
    // Mesmas colunas do convite de apresentação (InvitePresentationMeetingUseCase): país por 2 sinais, vínculo por consentimento.
    const { rows: [w] } = await this.pool.query<{
      country: string | null; phone_ar: boolean; has_link: boolean; opted_out: boolean; is_test: boolean; email: string | null;
    }>(
      `SELECT w.country, ${optedOutExistsSql('w.id')} AS opted_out, COALESCE(w.is_test, false) AS is_test,
              (regexp_replace(COALESCE(w.phone, ''), '[^0-9+]', '', 'g') ~ '^\\+?54') AS phone_ar,
              ((w.lgpd_consent_at IS NOT NULL OR w.terms_accepted_at IS NOT NULL OR w.privacy_accepted_at IS NOT NULL)
                AND COALESCE(w.email, '') NOT ILIKE '%@enlite.import' AND COALESCE(w.auth_uid, '') NOT LIKE 'base1import%') AS has_link,
              CASE WHEN COALESCE(w.email, '') = '' OR w.email ILIKE '%@enlite.import' OR COALESCE(w.auth_uid, '') LIKE 'base1import%'
                   THEN NULL ELSE w.email END AS email
         FROM workers w WHERE w.id = $1 LIMIT 1`,
      [workerId],
    );
    if (!w) return null;
    return { country: w.country, phoneAr: w.phone_ar, hasLink: w.has_link, optedOut: w.opted_out, isTest: w.is_test, email: w.email };
  }

  async contextFacts(workerId: string, jobPostingId: string | null): Promise<ReguaContextFacts> {
    const pendingItem = await this.pendingItem(workerId);
    if (!jobPostingId) {
      const { rows: [w] } = await this.pool.query<{ timezone: string | null }>(`SELECT timezone FROM workers WHERE id = $1`, [workerId]);
      return { tz: w?.timezone || DEFAULT_TZ, priority: null, hasRecruiterCalendar: false, pendingItem };
    }
    // DF-10: fuso da VAGA (`job_postings.timezone`, mig 180). SUP-20: agenda = o assignee tem vínculo Google `linked`.
    const { rows: [jp] } = await this.pool.query<{ timezone: string; priority: string | null; has_calendar: boolean }>(
      `SELECT jp.timezone, jp.priority,
              EXISTS (SELECT 1 FROM tactiq_links l WHERE jp.assignee_uid IS NOT NULL AND l.firebase_uid = jp.assignee_uid AND l.status = 'linked') AS has_calendar
         FROM job_postings jp WHERE jp.id = $1`,
      [jobPostingId],
    );
    return { tz: jp?.timezone || DEFAULT_TZ, priority: jp?.priority ?? null, hasRecruiterCalendar: jp?.has_calendar ?? false, pendingItem };
  }

  /** R03: falta documento obrigatório (mesma política do convite: `getRequiredColumns` da profissão). */
  private async pendingItem(workerId: string): Promise<boolean> {
    const { rows: [r] } = await this.pool.query<{ profession: string | null; docs: Record<string, unknown> | null }>(
      `SELECT w.profession, to_jsonb(wd) AS docs FROM workers w LEFT JOIN worker_documents wd ON wd.worker_id = w.id WHERE w.id = $1 LIMIT 1`,
      [workerId],
    );
    if (!r) return false;
    return getRequiredColumns(r.profession ?? null).some((col) => !r.docs?.[col]);
  }
}
