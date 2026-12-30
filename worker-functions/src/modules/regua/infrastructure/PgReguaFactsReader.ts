import type { Pool } from 'pg';
import { missingRequiredColumns } from './PgReguaPendingDocuments';
import { optedOutExistsSql } from '../../../shared/database/messagingOptOutFilter';
import { VACANCY_CLOSING_STATUSES } from '../../matching/domain/vacancyLifecycle';
import { PRESCREENING_EXPIRED_REASON } from '../../matching/application/prescreening/prescreeningFunnel';
import { PRESCREENING_WITHDRAWN_REASON } from '../../matching/application/prescreening/prescreeningWithdrawal';
import { LIMIT_EXEMPT_REGUA, LIMIT_EXEMPT_STEPS, MARKETING_WINDOW_MS } from '../domain/personLimit';
import type { MarketingUsage, PendingPrescreeningsReader, ReguaContextFacts, ReguaFactsReader, ReguaRecipient } from '../application/ports';

const STAGES_BEFORE_DECISION = ['INVITED', 'PRE_SCREENING', 'IN_PROGRESS'];
// Reasons with which the system itself moves the card to REJECTED: nobody decided, and the worker can start again.
const SYSTEM_REJECTIONS = [PRESCREENING_EXPIRED_REASON, PRESCREENING_WITHDRAWN_REASON];
const DEFAULT_TZ = 'America/Argentina/Buenos_Aires';

const OWES_PARAMS = [VACANCY_CLOSING_STATUSES, STAGES_BEFORE_DECISION, SYSTEM_REJECTIONS];
/**
 * The one rule of "still owes the questionnaire", for worker $1 and the vacancy in `posting`; $3-$5 are OWES_PARAMS.
 * Receipts keep the worker id of the event, which may have been merged into this one. A new session after WITHDRAWN makes it pending again.
 * The card never leaves REJECTED when the worker starts again, so the reason of the last move tells a system rejection from a decision.
 */
const owesPrescreeningSql = (posting: string): string => `EXISTS (
  WITH receipts AS (
    SELECT e.event_type, e.occurred_at, e.received_at FROM prescreening_event_receipt e
     WHERE e.job_posting_id = ${posting} AND e.worker_id IN (SELECT id FROM workers WHERE id = $1 OR merged_into_id = $1)
  ), latest AS (
    SELECT COALESCE((SELECT event_type FROM receipts WHERE event_type <> 'ANALYZED' ORDER BY occurred_at DESC, received_at DESC LIMIT 1), '') AS event_type
  )
  SELECT 1 FROM job_postings jp, latest
   WHERE jp.id = ${posting} AND jp.deleted_at IS NULL AND jp.status <> ALL($3::text[])
     AND latest.event_type <> 'WITHDRAWN'
     AND NOT EXISTS (SELECT 1 FROM receipts WHERE event_type = 'COMPLETED')
     AND NOT EXISTS (SELECT 1 FROM worker_job_applications decided
                      WHERE decided.worker_id = $1 AND decided.job_posting_id = ${posting} AND decided.application_funnel_stage <> ALL($4::text[])
                        AND NOT (decided.application_funnel_stage = 'REJECTED' AND COALESCE((
                          SELECT h.reason_category FROM worker_job_application_stage_history h
                           WHERE h.application_id = decided.id AND h.field_name = 'application_funnel_stage'
                           ORDER BY h.created_at DESC LIMIT 1), '') = ANY($5::text[]))))`;

/**
 * Applications `a` of worker $1, except the one to $2, that still owe the questionnaire.
 * Applied = INVITED with source 'manual' (clicked on apply) or already in the questionnaire; a system invite is not an application.
 */
const OTHER_PENDING_SQL = `a.worker_id = $1 AND a.job_posting_id IS DISTINCT FROM $2::uuid
          AND (a.application_funnel_stage IN ('PRE_SCREENING', 'IN_PROGRESS') OR (a.application_funnel_stage = 'INVITED' AND a.source = 'manual'))
          AND ${owesPrescreeningSql('a.job_posting_id')}`;

/** Fatos do worker e da vaga lidos do Postgres (spec 123 DF-3, DF-10, DF-13, DF-16, SUP-20). Nada é logado. */
export class PgReguaFactsReader implements ReguaFactsReader, PendingPrescreeningsReader {
  constructor(private readonly pool: Pool) {}

  async recipient(workerId: string): Promise<ReguaRecipient | null> {
    // País pela coluna `country` (sem exigir telefone +54, decisão de 17/12/2026); vínculo por consentimento.
    const { rows: [w] } = await this.pool.query<{
      country: string | null; has_link: boolean; opted_out: boolean; is_test: boolean; email: string | null;
    }>(
      `SELECT w.country, ${optedOutExistsSql('w.id')} AS opted_out, COALESCE(w.is_test, false) AS is_test,
              ((w.lgpd_consent_at IS NOT NULL OR w.terms_accepted_at IS NOT NULL OR w.privacy_accepted_at IS NOT NULL)
                AND COALESCE(w.email, '') NOT ILIKE '%@enlite.import' AND COALESCE(w.auth_uid, '') NOT LIKE 'base1import%') AS has_link,
              CASE WHEN COALESCE(w.email, '') = '' OR w.email ILIKE '%@enlite.import' OR COALESCE(w.auth_uid, '') LIKE 'base1import%'
                   THEN NULL ELSE w.email END AS email
         FROM workers w WHERE w.id = $1 LIMIT 1`,
      [workerId],
    );
    if (!w) return null;
    return { country: w.country, hasLink: w.has_link, optedOut: w.opted_out, isTest: w.is_test, email: w.email };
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

  async owesPrescreening(workerId: string, jobPostingId: string): Promise<boolean> {
    const { rows } = await this.pool.query(`SELECT 1 WHERE ${owesPrescreeningSql('$2::uuid')}`, [workerId, jobPostingId, ...OWES_PARAMS]);
    return rows.length > 0;
  }

  async nextPrescreening(workerId: string, exceptJobPostingId: string | null): Promise<string | null> {
    // Out: the ones with a sequence still open, or that ran to the end without an answer (who ignored it does not get it all again).
    const { rows } = await this.pool.query<{ job_posting_id: string }>(
      `SELECT a.job_posting_id FROM worker_job_applications a
        WHERE ${OTHER_PENDING_SQL}
          AND NOT EXISTS (SELECT 1 FROM regua_instances i WHERE i.regua = 'R03_PRESCREENING' AND i.worker_id = $1
                             AND i.job_posting_id = a.job_posting_id AND i.end_reason IS DISTINCT FROM 'STOPPED_BY_EVENT')
        ORDER BY (a.application_funnel_stage <> 'INVITED') DESC, a.applied_at DESC, a.id LIMIT 1`,
      [workerId, exceptJobPostingId, ...OWES_PARAMS],
    );
    return rows[0]?.job_posting_id ?? null;
  }

  async pendingPrescreenings(workerId: string, currentJobPostingId: string | null): Promise<number> {
    // One whose sequence ran to the end without an answer will not be sent again, so the message does not promise it.
    const { rows: [r] } = await this.pool.query<{ others: number }>(
      `SELECT COUNT(*)::int AS others FROM worker_job_applications a
        WHERE ${OTHER_PENDING_SQL}
          AND NOT EXISTS (SELECT 1 FROM regua_instances i WHERE i.regua = 'R03_PRESCREENING' AND i.worker_id = $1
                             AND i.job_posting_id = a.job_posting_id AND i.end_reason = 'SEQUENCE_FINISHED')`,
      [workerId, currentJobPostingId, ...OWES_PARAMS],
    );
    return r.others + 1;
  }

  async templateCategory(templateSlug: string): Promise<string | null> {
    const { rows: [t] } = await this.pool.query<{ category: string | null }>(`SELECT category FROM message_templates WHERE slug = $1`, [templateSlug]);
    return t?.category ?? null;
  }

  async marketingUsage(workerId: string, now: Date): Promise<MarketingUsage> {
    // The error code in the log decides, not only `delivery_status`: a late 'sent' callback overwrites 'undelivered' (222 of 326 refusals, prd 28/12/2026).
    const { rows: [u] } = await this.pool.query<{ last24h: number; meta_limited: boolean }>(
      `SELECT COUNT(*) FILTER (
                WHERE UPPER(t.category) = 'MARKETING'
                  AND mo.status NOT IN ('failed', 'suppressed')
                  AND COALESCE(mo.delivery_status, '') NOT IN ('failed', 'undelivered')
                  AND l.error_message IS NULL
                  AND NOT EXISTS (SELECT 1 FROM regua_steps s JOIN regua_instances i ON i.id = s.instance_id
                                   WHERE s.outbox_id = mo.id AND (i.regua = $3 OR s.step_code = ANY($4::text[])))
              )::int AS last24h,
              COALESCE(BOOL_OR(l.error_message LIKE '%63049%'), false) AS meta_limited
         FROM messaging_outbox mo
         LEFT JOIN message_templates t ON t.slug = mo.template_slug
         LEFT JOIN whatsapp_bulk_dispatch_logs l ON l.twilio_sid = mo.twilio_sid AND l.worker_id = mo.worker_id
        WHERE mo.worker_id = $1 AND mo.created_at > $2`,
      [workerId, new Date(now.getTime() - MARKETING_WINDOW_MS), LIMIT_EXEMPT_REGUA, LIMIT_EXEMPT_STEPS],
    );
    return { last24h: u.last24h, metaLimited: u.meta_limited };
  }

  /** R03: falta documento obrigatório (mesma política do convite: `getRequiredColumns` da profissão). */
  private async pendingItem(workerId: string): Promise<boolean> {
    return (await missingRequiredColumns(this.pool, workerId)).length > 0;
  }
}
