import { Pool } from 'pg';
import { KMSEncryptionService } from '@shared/security/KMSEncryptionService';
import { DECRYPT_BATCH } from '@shared/security/decryptBatch';
import { optedOutExistsSql } from '@shared/database/messagingOptOutFilter';
import { liveInviteReservationSql, staleSendingSql } from '@shared/database/outboxStateSql';
import { countryArSql, hasLinkSql, isArPhone, phoneArSql } from '@shared/database/verifiableLinkSql';
import { deliveryPhoneOf, PhoneDecrypter } from '@shared/messaging/deliveryPhone';
import { logger } from '@shared/logging';
import { UNKNOWN_OUTCOME_PREFIX } from '../domain/outboxOutcome';

/**
 * DONO ÚNICO de "este prestador pode receber o convite desta vaga?" (spec 106, DF-1).
 * O POST individual e o automático (e, depois, o GET, o card e o lote) leem DAQUI. Os literais de status,
 * de slug de convite e as janelas moram só neste arquivo (varredura `invite-verdict-single-owner.test.ts`).
 */

export const INVITE_SLUG_COMPLETE = 'ar_vacancy_match_complete';
export const INVITE_SLUG_INCOMPLETE = 'ar_vacancy_match_incomplete';

/** Templates de convite de vaga. Única declaração. */
export const VACANCY_INVITE_TEMPLATE_SLUGS: readonly string[] = [INVITE_SLUG_COMPLETE, INVITE_SLUG_INCOMPLETE];

/** O convite de vaga SEMPRE sai pela API oficial (Constituição II.10), nunca pelo campo `messaging_channel`. */
export const VACANCY_INVITE_CHANNEL = 'twilio' as const;

/** Códigos que o veredito pode devolver. O front espelha só para i18n (teste de contrato). */
export const VACANCY_INVITE_CODES = [
  'WORKER_STATUS_INVALID',
  'OPTED_OUT',
  'WORKER_NO_PHONE',
  'PHONE_UNREADABLE',
  'NOT_AR_CONTACT',
  'NO_VERIFIABLE_LINK',
  'UNANSWERED_THROTTLE',
  'INVITE_IN_PROGRESS',
  'ALREADY_INVITED',
  'COOLDOWN',
  'RESEND_COOLDOWN',
  'VERDICT_UNAVAILABLE',
] as const;
export type VacancyInviteCode = (typeof VACANCY_INVITE_CODES)[number];

// Threshold de convites sem-resposta antes de pausar o envio manual (pausa reversível, NÃO é opt-out).
const MAX_UNANSWERED = Number(process.env.MANUAL_INVITE_MAX_UNANSWERED ?? 3);

// Janela entre dois convites quaisquer ao mesmo prestador (dias). Em env, valor de hoje (spec 106, Q-1).
export const INVITE_COOLDOWN_DAYS = Number(process.env.MANUAL_INVITE_COOLDOWN_DAYS ?? 3);

// Janela mínima entre dois REENVIOS manuais para a mesma pessoa na mesma vaga (REQ-08). Horas.
export const RESEND_COOLDOWN_HOURS = Number(process.env.MANUAL_RESEND_COOLDOWN_HOURS ?? 24);

// Teto de decifrações KMS por request (DF-16 c). Default = tamanho de página que já existe (500).
const envCap = Number(process.env.INVITE_VERDICT_DECRYPT_CAP);
export const INVITE_VERDICT_DECRYPT_CAP = Number.isFinite(envCap) && envCap > 0 ? envCap : 500;

const slugList = VACANCY_INVITE_TEMPLATE_SLUGS.map((s) => `'${s}'`).join(', ');

/**
 * FONTE ÚNICA da janela de reenvio (D200.1): a mesma expressão decide o 422 do guard E o `resendBlockedReason`
 * do card do funil. Conta o envio gravado desta vaga E a falha ambígua ("pode ter saído", DF-18).
 * Devolve o instante em que a janela ABRE (último evento + janela) ou NULL.
 */
export function resendCooldownUntilSql(workerExpr: string, jobExpr: string, hoursParam: string): string {
  return `(SELECT MAX(e.at) + (${hoursParam} * INTERVAL '1 hour')
    FROM (
      SELECT dispatched_at AS at
        FROM whatsapp_bulk_dispatch_logs
       WHERE worker_id = ${workerExpr} AND job_posting_id = ${jobExpr} AND status = 'sent'
      UNION ALL
      SELECT COALESCE(o.processed_at, o.created_at) AS at
        FROM messaging_outbox o
       WHERE o.worker_id = ${workerExpr} AND o.job_posting_id = ${jobExpr}
         AND o.template_slug IN (${slugList})
         AND o.status = 'failed' AND o.error LIKE '${UNKNOWN_OUTCOME_PREFIX}' || '%'
    ) e
    WHERE e.at > NOW() - (${hoursParam} * INTERVAL '1 hour'))`;
}

export type VacancyInviteMode = 'invite' | 'resend';

export interface VacancyInviteGuardOptions {
  /**
   * `invite` (default): todas as travas. `resend`: reenvio EXPLÍCITO (botão do Kanban) — troca o cooldown global
   * e a idempotência de 7 dias pela janela de RESEND_COOLDOWN_HOURS; mantém todas as réguas permanentes.
   */
  mode?: VacancyInviteMode;
  /** Decifrador (teste injeta um dublê; produção usa o KMS). */
  enc?: PhoneDecrypter;
}

export interface InviteVerdictParams {
  cooldownDaysParam: string;
  maxUnansweredParam: string;
  resendHoursParam: string;
  /** Placeholder do id da outbox a ignorar na reserva viva (a 105 usa no envio). */
  excludeOutboxIdParam?: string;
}

/** Linha da `inviteVerdictSql`: a parte que o SQL decide + o que o invólucro precisa para a C2 no número que recebe. */
export interface InviteVerdictRow {
  worker_id: string;
  worker_status: string | null;
  code_pre: string | null;
  country_ar: boolean;
  phone_ar_plain: boolean;
  has_wa: boolean;
  whatsapp_phone_encrypted: string | null;
  phone: string | null;
  /** C1 e tudo depois. Só é lido por `resolveInviteVerdicts` (varredura DF-10 g). */
  code_post: string | null;
  until: Date | string | null;
  template_slug: string | null;
}

export type VacancyInviteGuardResult =
  | { allowed: true; templateSlug: string; to: string; workerStatus: string | null }
  | { allowed: false; code: string; detail: string; until?: string; templateSlug: string | null; workerStatus: string | null; notFound?: boolean };

const DETAIL: Record<VacancyInviteCode, string> = {
  WORKER_STATUS_INVALID: 'Worker em status que não pode receber convite de match.',
  OPTED_OUT: 'Worker pediu para não receber mensagens (opt-out).',
  WORKER_NO_PHONE: 'Worker não possui número de telefone cadastrado',
  PHONE_UNREADABLE: 'Não foi possível ler o telefone cadastrado do worker.',
  NOT_AR_CONTACT: 'Não foi possível confirmar que o país e o telefone do worker sejam da Argentina.',
  NO_VERIFIABLE_LINK: 'Worker sem vínculo verificável com a Enlite (sem aceite de termos ou ficha importada).',
  UNANSWERED_THROTTLE: 'Worker já recebeu convites de vaga sem nunca responder (nenhuma candidatura avançou de INVITED). Envio pausado até engajar.',
  INVITE_IN_PROGRESS: 'Worker tem um convite em andamento.',
  ALREADY_INVITED: 'Worker já foi convidado para esta vaga nos últimos 7 dias.',
  COOLDOWN: `Worker recebeu uma mensagem nos últimos ${INVITE_COOLDOWN_DAYS} dias.`,
  RESEND_COOLDOWN: `Já houve um envio para esta pessoa nesta vaga nas últimas ${RESEND_COOLDOWN_HOURS} horas.`,
  VERDICT_UNAVAILABLE: 'Não foi possível verificar agora; tente de novo em alguns minutos.',
};

export function inviteDetailOf(code: string): string {
  return (DETAIL as Record<string, string>)[code] ?? code;
}

/**
 * A expressão do veredito: subconsulta de 1 linha por prestador (zero linhas = prestador inexistente).
 * `code_pre` = status, opt-out, telefone vazio. `code_post` = C1 e tudo depois. A C2 fica no invólucro
 * (`resolveInviteVerdicts`) porque o número que recebe vem cifrado (KMS) — o SQL não o lê.
 * `until` pertence ao `code_post`. Eventos só de GRAVAÇÃO (DF-3/DF-4).
 */
export function inviteVerdictSql(
  workerExpr: string,
  jobExpr: string,
  mode: VacancyInviteMode,
  p: InviteVerdictParams,
): string {
  if (mode !== 'invite' && mode !== 'resend') throw new Error(`mode inválido: ${String(mode)}`);
  const cd = `(${p.cooldownDaysParam}::numeric * INTERVAL '1 day')`;
  const unk = `o.status = 'failed' AND o.error LIKE '${UNKNOWN_OUTCOME_PREFIX}' || '%'`;
  return `SELECT w.id AS worker_id, w.status AS worker_status, v.code_pre, ${countryArSql('w')} AS country_ar, ${phoneArSql('w.phone')} AS phone_ar_plain,
       (NULLIF(w.whatsapp_phone_encrypted, '') IS NOT NULL) AS has_wa, w.whatsapp_phone_encrypted, w.phone,
       v.code_post,
       CASE v.code_post
         WHEN 'COOLDOWN' THEN t.cooldown_until
         WHEN 'ALREADY_INVITED' THEN t.job_until
         WHEN 'RESEND_COOLDOWN' THEN t.resend_until
       END AS until,
       v.template_slug
  FROM workers w
  CROSS JOIN LATERAL (
    SELECT MAX(s.at) FILTER (WHERE s.cd AND s.at > NOW() - ${cd}) + ${cd} AS cooldown_until,
           MAX(s.at) FILTER (WHERE s.jb AND s.at > NOW() - INTERVAL '7 days') + INTERVAL '7 days' AS job_until,
           ${resendCooldownUntilSql('w.id', jobExpr, p.resendHoursParam)} AS resend_until
    FROM (
      SELECT l.dispatched_at AS at, true AS cd, (l.job_posting_id = ${jobExpr}) AS jb
        FROM whatsapp_bulk_dispatch_logs l
       WHERE l.worker_id = w.id AND l.status = 'sent'
         AND l.dispatched_at > NOW() - (GREATEST(${p.cooldownDaysParam}::numeric, 7) * INTERVAL '1 day')
      UNION ALL
      SELECT COALESCE(o.processed_at, o.created_at) AS at,
             ((o.template_slug IN (${slugList}) AND o.status = 'sent') OR (${unk}) OR (${staleSendingSql('o')})) AS cd,
             (o.job_posting_id = ${jobExpr}
              AND ((o.template_slug IN (${slugList}) AND o.status IN ('pending', 'sending', 'sent')
                    AND o.created_at > NOW() - INTERVAL '7 days')
                   OR (${unk}))) AS jb
        FROM messaging_outbox o
       WHERE o.worker_id = w.id
         AND o.created_at > NOW() - (GREATEST(${p.cooldownDaysParam}::numeric, 7) * INTERVAL '1 day')
    ) s
  ) t
  CROSS JOIN LATERAL (
    SELECT EXISTS (
      SELECT 1 FROM messaging_outbox o
       WHERE o.worker_id = w.id AND o.template_slug IN (${slugList})
         AND ${liveInviteReservationSql('o', p.excludeOutboxIdParam)}
    ) AS live
  ) r
  CROSS JOIN LATERAL (
    SELECT
      CASE
        WHEN w.status IS NULL OR w.status NOT IN ('REGISTERED', 'INCOMPLETE_REGISTER') THEN 'WORKER_STATUS_INVALID'
        WHEN ${optedOutExistsSql('w.id')} THEN 'OPTED_OUT'
        WHEN NULLIF(w.whatsapp_phone_encrypted, '') IS NULL AND NULLIF(w.phone, '') IS NULL THEN 'WORKER_NO_PHONE'
      END AS code_pre,
      CASE
        WHEN NOT ${hasLinkSql('w')} THEN 'NO_VERIFIABLE_LINK'
        WHEN (SELECT count(*) FROM whatsapp_bulk_dispatch_logs l
               WHERE l.worker_id = w.id AND l.status = 'sent' AND l.template_slug IN (${slugList})) >= ${p.maxUnansweredParam}::int
             AND NOT EXISTS (SELECT 1 FROM worker_job_applications a
                              WHERE a.worker_id = w.id AND a.application_funnel_stage <> 'INVITED') THEN 'UNANSWERED_THROTTLE'
        WHEN r.live THEN 'INVITE_IN_PROGRESS'
        WHEN '${mode}' = 'resend' AND t.resend_until > NOW() THEN 'RESEND_COOLDOWN'
        WHEN '${mode}' = 'invite' AND GREATEST(t.cooldown_until, t.job_until) > NOW() THEN
          CASE WHEN t.job_until > NOW() AND t.job_until >= COALESCE(t.cooldown_until, '-infinity'::timestamptz)
               THEN 'ALREADY_INVITED' ELSE 'COOLDOWN' END
      END AS code_post,
      CASE w.status WHEN 'REGISTERED' THEN '${INVITE_SLUG_COMPLETE}' WHEN 'INCOMPLETE_REGISTER' THEN '${INVITE_SLUG_INCOMPLETE}' END AS template_slug
  ) v
 WHERE w.id = ${workerExpr}`;
}

type PhoneOutcome = { phone: string } | { failed: true };

export interface ResolveOptions {
  /** Teto de decifrações desta chamada (default: INVITE_VERDICT_DECRYPT_CAP). */
  decryptCap?: number;
  /**
   * Memo por `workerId` para dividir decifrações entre chamadas DA MESMA request (lista + meta, 107).
   * Nunca global ao módulo: sem este argumento, cada chamada começa vazia.
   */
  memo?: Map<string, Promise<PhoneOutcome>>;
}

function refuse(row: InviteVerdictRow, code: VacancyInviteCode, until?: string): VacancyInviteGuardResult {
  return {
    allowed: false,
    code,
    detail: inviteDetailOf(code),
    ...(until ? { until } : {}),
    templateSlug: row.template_slug,
    workerStatus: row.worker_status,
  };
}

/**
 * INVÓLUCRO: aplica, NA ORDEM da DF-2, `code_pre` → número que recebe (C2) → `code_post`.
 * Decifra SÓ as linhas com `code_pre` nulo e WhatsApp cifrado, em lotes de DECRYPT_BATCH, com memo por `workerId`
 * e teto por chamada. Falha do KMS vira `VERDICT_UNAVAILABLE` por linha — NUNCA cai no `phone` e nunca derruba as outras.
 * Não loga telefone.
 */
export async function resolveInviteVerdicts(
  rows: InviteVerdictRow[],
  enc: PhoneDecrypter,
  opts: ResolveOptions = {},
): Promise<VacancyInviteGuardResult[]> {
  const cap = opts.decryptCap ?? INVITE_VERDICT_DECRYPT_CAP;
  const memo = opts.memo ?? new Map<string, Promise<PhoneOutcome>>();

  const resolveOne = (row: InviteVerdictRow): Promise<PhoneOutcome> =>
    deliveryPhoneOf(row, enc).then(
      (phone) => ({ phone }) as PhoneOutcome,
      (): PhoneOutcome => {
        logger.warn({ workerId: row.worker_id }, 'vacancy_invite.decrypt_failed');
        return { failed: true };
      },
    );

  // 1) quem precisa decifrar (únicos por workerId), respeitando o teto
  const toResolve: InviteVerdictRow[] = [];
  const overCap = new Set<string>();
  for (const row of rows) {
    if (row.code_pre || !row.has_wa || memo.has(row.worker_id) || overCap.has(row.worker_id)) continue;
    if (toResolve.length >= cap) { overCap.add(row.worker_id); continue; }
    toResolve.push(row);
    // reserva o lugar no memo já com uma promessa pendente preenchida logo abaixo, em lotes
    memo.set(row.worker_id, undefined as unknown as Promise<PhoneOutcome>);
  }
  for (let i = 0; i < toResolve.length; i += DECRYPT_BATCH) {
    const batch = toResolve.slice(i, i + DECRYPT_BATCH);
    const done = await Promise.all(batch.map(resolveOne));
    batch.forEach((row, k) => memo.set(row.worker_id, Promise.resolve(done[k])));
  }

  // 2) aplica a ordem da DF-2 linha a linha
  const out: VacancyInviteGuardResult[] = [];
  for (const row of rows) {
    if (row.code_pre) { out.push(refuse(row, row.code_pre as VacancyInviteCode)); continue; }

    let to: string;
    let phoneIsAr: boolean;
    if (row.has_wa) {
      const cached = memo.get(row.worker_id);
      if (!cached) { out.push(refuse(row, 'VERDICT_UNAVAILABLE')); continue; }
      const r = await cached;
      if ('failed' in r) { out.push(refuse(row, 'VERDICT_UNAVAILABLE')); continue; }
      if (!r.phone) { out.push(refuse(row, 'PHONE_UNREADABLE')); continue; }
      to = r.phone;
      phoneIsAr = isArPhone(r.phone);
    } else {
      to = row.phone ?? '';
      phoneIsAr = row.phone_ar_plain;
    }
    if (!row.country_ar || !phoneIsAr) { out.push(refuse(row, 'NOT_AR_CONTACT')); continue; }
    if (row.code_post) {
      out.push(refuse(row, row.code_post as VacancyInviteCode, row.until ? new Date(row.until).toISOString() : undefined));
      continue;
    }
    out.push({ allowed: true, templateSlug: row.template_slug as string, to, workerStatus: row.worker_status });
  }
  return out;
}

/**
 * Guard reutilizável do convite de vaga (POST individual manual e automático). Invólucro de 1 query sobre
 * `inviteVerdictSql` + `resolveInviteVerdicts`. Assinatura mantida; o ramo `allowed` ganha `templateSlug` e `to`.
 * Prestador inexistente = `{ allowed:false, notFound:true }` (o controller responde 404).
 */
export async function assertVacancyInviteAllowed(
  db: Pool,
  workerId: string,
  jobPostingId: string,
  options: VacancyInviteGuardOptions = {},
): Promise<VacancyInviteGuardResult> {
  const mode: VacancyInviteMode = options.mode ?? 'invite';
  const res = await db.query<InviteVerdictRow>(
    inviteVerdictSql('$1', '$2', mode, {
      cooldownDaysParam: '$3',
      maxUnansweredParam: '$4',
      resendHoursParam: '$5',
    }),
    [workerId, jobPostingId, INVITE_COOLDOWN_DAYS, MAX_UNANSWERED, RESEND_COOLDOWN_HOURS],
  );
  if (res.rows.length === 0) {
    return { allowed: false, code: 'WORKER_NOT_FOUND', detail: 'Worker não encontrado', templateSlug: null, workerStatus: null, notFound: true };
  }
  const [verdict] = await resolveInviteVerdicts(res.rows, options.enc ?? new KMSEncryptionService());
  return verdict;
}
