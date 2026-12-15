import { Pool } from 'pg';

export interface TalentumWebhookHealth {
  /** Linhas da inbox em FAILED / REJECTED_SCHEMA / UNSUPPORTED, sem corte de idade (saem quando o redrive muda o estado). */
  inbox_falha: number;
  /** Linhas RECEIVED há mais de `INBOX_PENDENTE_MINUTOS` sem processar. */
  inbox_pendente: number;
  /** Espelho COMPLETED há mais de `VEREDITO_AUSENTE_HORAS` sem veredito chegar, só se a inbox já viu essa candidatura. */
  veredito_ausente: number;
  /** 1 se, a partir de `SILENCIO_HORA_INICIO + SILENCIO_HORAS` e antes de `SILENCIO_HORA_FIM` (hora AR), a entrada de pré-triagem ficou em 0 nas últimas `SILENCIO_HORAS` — soma das DUAS fontes: linhas da `talentum_webhook_inbox` + recibos do prescreening-service (`prescreening_event_receipt`); senão 0. */
  silencio: number;
  /** Candidaturas com linha na inbox em que o card do Kanban diverge do veredito do espelho e o último movimento da trilha foi automático. */
  card_divergence: number;
}

/** N da decisão 1 (confirmado pela medição P3): tempo máximo entre COMPLETED e o veredito. */
export const VEREDITO_AUSENTE_HORAS = 2;
export const INBOX_PENDENTE_MINUTOS = 15;
export const SILENCIO_HORAS = 6;
export const SILENCIO_TIMEZONE = 'America/Argentina/Buenos_Aires';
/** Janela (hora local, [início, fim)) em que o silêncio da inbox é anormal. */
export const SILENCIO_HORA_INICIO = 9;
export const SILENCIO_HORA_FIM = 21;

/** Estados de erro da inbox. */
export const INBOX_ESTADOS_FALHA: readonly string[] = ['FAILED', 'REJECTED_SCHEMA', 'UNSUPPORTED'];
/** Todos acionáveis pelo redrive: contam enquanto o estado existir, sem corte de idade. */
export const INBOX_FALHA_SEM_CORTE: readonly string[] = INBOX_ESTADOS_FALHA;
/** Único status do espelho que conta como "veredito ausente". IN_PROGRESS (abandono) NUNCA entra. */
export const ESPELHO_STATUS_SEM_VEREDITO: readonly string[] = ['COMPLETED'];

/**
 * Decisão 4 (spec 111). Predicado de estado, SEM gravar nada: o dono do número é esta SQL. Card = `worker_job_applications` pelo par
 * (worker_id, job_posting_id) do espelho. Fora da contagem: espelho sem linha na inbox (legado), card sem trilha (movimento
 * desconhecido) e último movimento de humano nosso (`changed_by` que não é vazio, `system:*` nem `talentum:*`).
 */
export const CARD_DIVERGENCE_SQL = `
  SELECT count(DISTINCT w.id)::int AS n
  FROM talentum_prescreenings p
  JOIN worker_job_applications w ON w.worker_id = p.worker_id AND w.job_posting_id = p.job_posting_id
  JOIN LATERAL (SELECT h.changed_by FROM worker_job_application_stage_history h
                 WHERE h.application_id = w.id AND h.field_name = 'application_funnel_stage'
                 ORDER BY h.created_at DESC, h.id DESC LIMIT 1) last_move ON true
  WHERE EXISTS (SELECT 1 FROM talentum_webhook_inbox i
                 WHERE i.talentum_prescreening_id = p.talentum_prescreening_id
                   AND i.talentum_profile_id = p.talentum_profile_id)
    AND (COALESCE(last_move.changed_by, '') = '' OR last_move.changed_by LIKE 'system:%' OR last_move.changed_by LIKE 'talentum:%')
    AND (
      (p.status IN ('QUALIFIED', 'IN_DOUBT')
        AND (w.application_funnel_stage = 'REJECTED'
             OR funnel_stage_precedence(w.application_funnel_stage) < funnel_stage_precedence(p.status)))
      OR (p.status IN ('NOT_QUALIFIED', 'EXPIRED')
        AND w.application_funnel_stage <> 'REJECTED'
        AND funnel_stage_precedence(w.application_funnel_stage) <= funnel_stage_precedence('QUALIFIED'))
    )`;

/** Hora (0-23) em `timeZone`, calculada por Intl — independe do TZ do processo. */
export function hourInZone(now: Date, timeZone: string): number {
  const h = new Intl.DateTimeFormat('en-GB', { timeZone, hour: 'numeric', hourCycle: 'h23' }).format(now);
  return Number(h);
}

/**
 * Diagnóstico read-only do webhook do Talentum (spec 095 F4, T-095-40) — predicado de ESTADO, molde
 * `ItineraryDailyRunHealthService`: continua verdadeiro enquanto o problema existir. Zero escrita, sem PII: só contagens.
 * `now` entra como parâmetro SQL (não `now()` do banco) para o relógio falso valer.
 */
export class TalentumWebhookHealthService {
  constructor(private readonly pool: Pool) {}

  async getHealth(now: Date = new Date()): Promise<TalentumWebhookHealth> {
    const ago = (ms: number) => new Date(now.getTime() - ms);
    const count = async (sql: string, params: unknown[]): Promise<number> => {
      const { rows } = await this.pool.query<{ n: number | string }>(sql, params);
      return Number(rows[0]?.n ?? 0);
    };

    const inbox_falha = await count(
      'SELECT count(*)::int AS n FROM talentum_webhook_inbox WHERE state = ANY($1::text[])',
      [INBOX_FALHA_SEM_CORTE],
    );
    const inbox_pendente = await count(
      'SELECT count(*)::int AS n FROM talentum_webhook_inbox WHERE state = $1 AND received_at < $2',
      ['RECEIVED', ago(INBOX_PENDENTE_MINUTOS * 60_000)],
    );
    const veredito_ausente = await count(
      `SELECT count(*)::int AS n FROM talentum_prescreenings p
       WHERE p.status = ANY($1::text[]) AND p.updated_at < $2
         AND EXISTS (SELECT 1 FROM talentum_webhook_inbox i
                      WHERE i.talentum_prescreening_id = p.talentum_prescreening_id
                        AND i.talentum_profile_id = p.talentum_profile_id)`,
      [ESPELHO_STATUS_SEM_VEREDITO, ago(VEREDITO_AUSENTE_HORAS * 3_600_000)],
    );

    const hora = hourInZone(now, SILENCIO_TIMEZONE);
    let silencio = 0;
    if (hora >= SILENCIO_HORA_INICIO + SILENCIO_HORAS && hora < SILENCIO_HORA_FIM) {
      // Duas fontes: a pré-triagem migrou da Talentum para o nosso serviço, e a inbox sozinha dispararia alarme falso.
      const recentes = await count(
        `SELECT (SELECT count(*) FROM talentum_webhook_inbox WHERE received_at >= $1)::int
              + (SELECT count(*) FROM prescreening_event_receipt WHERE received_at >= $1)::int AS n`,
        [ago(SILENCIO_HORAS * 3_600_000)],
      );
      silencio = recentes === 0 ? 1 : 0;
    }
    const card_divergence = await count(CARD_DIVERGENCE_SQL, []);
    return { inbox_falha, inbox_pendente, veredito_ausente, silencio, card_divergence };
  }
}
