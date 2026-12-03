import type { Pool } from 'pg';
import { DatabaseConnection } from '@shared/database/DatabaseConnection';
import { withActorContext } from '@shared/database/actorContext';
import { OPERATION_TIMEZONE } from '../domain/interviewSchedule';
import type { EnquadreWeeklyReport } from '../domain/enquadreWeeklyReport';
import type { EnquadreReportReader } from '../application/ports/EnquadreReportPorts';

/**
 * PgEnquadreReportReader (spec 112) — o SQL do script `relatorio-enquadres` do ebrain, que é a referência de regra.
 * Uma consulta, três agregados (encuadres por dia, convocações por dia × hora, links por dia × hora × canal), no máximo
 * 7 × 24 linhas cada. Só SELECT. Só contagens: nenhuma coluna de worker além de `id` em `count`.
 *
 * - Semana: domingo a sábado em BA, a partir de `$1` (`YYYY-MM-DD`). `::timestamp AT TIME ZONE` = hora de parede, independe
 *   do `TimeZone` da sessão.
 * - Convocados: participações com `release_kind IS DISTINCT FROM 'removed'`, pelo `starts_at` do EVENTO (regra da tela).
 * - Convocações: `enquadre_event_participants.created_at` na semana, de qualquer encuadre (o script não filtra `removed` aqui).
 * - Links: `job_posting_audit_log` com `field_name = 'social_short_links'` e `before = null` (o canal `site` não é auditado).
 * - Nenhuma tabela lida tem RLS hoje; `withActorContext` fica pelo padrão da casa (a rota de job usa `systemContextMiddleware`).
 */
export const ENQUADRE_REPORT_SQL = `
WITH r AS (
  SELECT ini, (ini::timestamp AT TIME ZONE '${OPERATION_TIMEZONE}') t0, ((ini + 7)::timestamp AT TIME ZONE '${OPERATION_TIMEZONE}') t1
    FROM (SELECT $1::date - extract(dow FROM $1::date)::int AS ini) w
), ev AS (
  SELECT (ev.starts_at AT TIME ZONE '${OPERATION_TIMEZONE}')::date dia, ev.id, p.id pid, p.outcome
    FROM enquadre_events ev JOIN r ON ev.starts_at >= r.t0 AND ev.starts_at < r.t1
    LEFT JOIN enquadre_event_participants p ON p.event_id = ev.id AND p.release_kind IS DISTINCT FROM 'removed'
), conv AS (
  SELECT (p.created_at AT TIME ZONE '${OPERATION_TIMEZONE}')::date dia, extract(hour FROM p.created_at AT TIME ZONE '${OPERATION_TIMEZONE}')::int h, count(*)::int n
    FROM enquadre_event_participants p JOIN r ON p.created_at >= r.t0 AND p.created_at < r.t1
   GROUP BY 1, 2
), lk AS (
  SELECT (a.created_at AT TIME ZONE '${OPERATION_TIMEZONE}')::date dia, extract(hour FROM a.created_at AT TIME ZONE '${OPERATION_TIMEZONE}')::int h,
         a.changes->'after'->>'channel' canal, a.job_posting_id
    FROM job_posting_audit_log a JOIN r ON a.created_at >= r.t0 AND a.created_at < r.t1
   WHERE a.field_name = 'social_short_links' AND a.changes->'before' = 'null'::jsonb
)
SELECT json_build_object(
  'weekStart', (SELECT to_char(ini, 'YYYY-MM-DD') FROM r),
  'generatedAt', to_char(now() AT TIME ZONE '${OPERATION_TIMEZONE}', 'DD/MM/YYYY HH24:MI'),
  'days', (SELECT COALESCE(json_agg(x ORDER BY x.day), '[]') FROM (
      SELECT to_char(dia, 'YYYY-MM-DD') AS day, count(DISTINCT id) AS events, count(pid) AS invited,
             count(pid) FILTER (WHERE outcome = 'selected') AS selected,
             count(pid) FILTER (WHERE outcome = 'quick_response') AS "quickResponse",
             count(pid) FILTER (WHERE outcome = 'rejected') AS rejected,
             count(pid) FILTER (WHERE outcome = 'returned') AS returned
        FROM ev GROUP BY dia) x),
  'invitations', (SELECT COALESCE(json_agg(json_build_object('day', to_char(dia, 'YYYY-MM-DD'), 'hour', h, 'count', n)), '[]') FROM conv),
  'links', (SELECT COALESCE(json_agg(json_build_object('day', to_char(dia, 'YYYY-MM-DD'), 'hour', h, 'channel', canal, 'count', n)), '[]') FROM (
      SELECT dia, h, canal, count(*)::int n FROM lk GROUP BY 1, 2, 3) y),
  'linkPostings', (SELECT count(DISTINCT job_posting_id) FROM lk)
) AS report`;

export class PgEnquadreReportReader implements EnquadreReportReader {
  private poolMemo?: Pool;

  constructor(pool?: Pool) {
    this.poolMemo = pool;
  }

  private get pool(): Pool {
    this.poolMemo ??= DatabaseConnection.getInstance().getPool();
    return this.poolMemo;
  }

  async read(referenceDate: string): Promise<EnquadreWeeklyReport> {
    return withActorContext(this.pool, async (client) => {
      const res = await client.query<{ report: EnquadreWeeklyReport }>(ENQUADRE_REPORT_SQL, [referenceDate]);
      return res.rows[0].report;
    });
  }
}
