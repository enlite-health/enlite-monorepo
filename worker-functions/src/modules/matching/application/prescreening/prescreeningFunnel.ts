/**
 * Regras do funil do webhook Talentum que MAIS DE UM chamador precisa (o `ProcessPrescreeningEvent` e o script
 * `reconciliar-talentum-sem-worker`). Uma só implementação: o card espelha o Talentum e o script nunca reinterpreta.
 */
import { normalizePhoneAR } from '@shared/utils/phoneNormalization';
import type { TalentumPrescreeningStatus } from '../../domain/TalentumPrescreening';

interface Queryable {
  query(sql: string, params?: unknown[]): Promise<{ rows: Array<Record<string, any>> }>;
}

/**
 * Etapa do funil a partir do `subtype` do webhook (+ `statusLabel` no ANALYZED).
 * Migration 230: 'INITIATED' (Talentum) → 'PRE_SCREENING' (canônico). 'ANALYZED' é SENTINELA local (ANALYZED sem
 * label, ou label PENDING): quem consome pula o upsert do WJA. Nunca é persistida em `application_funnel_stage`.
 */
export function deriveFunnelStage(subtype: string, statusLabel?: string | null): string {
  // ANALYZED e STATUS_CHANGED (mudança manual no painel) têm o statusLabel livre no schema: rótulo fora da lista (ex.:
  // COMPLETED_NO_ANALYSIS, "Entrevista") vira a sentinela 'ANALYZED' = não mexe no card (nunca a etapa literal).
  if (subtype === 'STATUS_CHANGED' || subtype === 'ANALYZED') {
    if (!statusLabel || !STATUS_CHANGED_LABELS.includes(statusLabel) || statusLabel === 'PENDING') return 'ANALYZED';
    return statusLabel;
  }
  if (subtype === 'INITIATED') return 'PRE_SCREENING';
  return subtype;
}

const ANALYZED_LABELS: readonly string[] = ['QUALIFIED', 'NOT_QUALIFIED', 'IN_DOUBT', 'PENDING'];
// Os rótulos que o `ANALYZED` aceitava antes de o schema abrir (+ EXPIRED).
const STATUS_CHANGED_LABELS: readonly string[] = [...ANALYZED_LABELS, 'EXPIRED'];

// Os 9 valores do CHECK `talentum_prescreenings_status_check`: rótulo fora disto gravaria 23514 e travaria a chave.
const MIRROR_STATUSES: readonly TalentumPrescreeningStatus[] = [
  'QUALIFIED', 'NOT_QUALIFIED', 'IN_DOUBT', 'PENDING', 'EXPIRED', 'INITIATED', 'IN_PROGRESS', 'COMPLETED', 'ANALYZED',
];

/**
 * Status do espelho (`talentum_prescreenings.status`) a gravar para o evento. ANALYZED (com label) e STATUS_CHANGED
 * gravam o `statusLabel` só se o CHECK o aceita; fora disso devolve 'INITIATED' (precedência 0 da
 * `talentum_status_precedence`: o upsert nunca regride, então o espelho gravado fica como está). ANALYZED sem label = 'ANALYZED'.
 */
export function mirrorStatusFor(subtype: string, statusLabel?: string | null): TalentumPrescreeningStatus {
  if (subtype === 'STATUS_CHANGED' || (subtype === 'ANALYZED' && statusLabel)) {
    return MIRROR_STATUSES.find((s) => s === statusLabel) ?? 'INITIATED';
  }
  return subtype as TalentumPrescreeningStatus; // demais subtypes: o enum do schema já são valores do CHECK
}

/**
 * Etapa do funil a partir do `talentum_prescreenings.status` JÁ GRAVADO (scripts de correção de dado). O webhook grava o
 * `statusLabel` no lugar de 'ANALYZED'; um 'ANALYZED' cru (sem label) NUNCA vai para o WJA (violaria o CHECK de
 * `application_funnel_stage`): usa-se o `label` informado pelo chamador (do Talentum); sem label → `null`.
 * `null` também para a sentinela do webhook (PENDING). Devolve a etapa ORIGINAL (NOT_QUALIFIED não é convertida aqui:
 * use `toPersistedFunnelStage` ao gravar).
 */
export function funnelStageFromStoredStatus(status: string, label?: string | null): string | null {
  const derived = status === 'ANALYZED'
    ? deriveFunnelStage('ANALYZED', label && ANALYZED_LABELS.includes(label) ? label : null)
    : ANALYZED_LABELS.includes(status)
      ? deriveFunnelStage('ANALYZED', status)
      : deriveFunnelStage(status);
  return derived === 'ANALYZED' ? null : derived;
}

/** F3 (mig 191): NOT_QUALIFIED não existe no enum de `application_funnel_stage` — vira REJECTED antes do upsert. */
export function toPersistedFunnelStage(funnelStage: string): string {
  // EXPIRED (D626, spec 095 §3.4) também não existe no enum de `application_funnel_stage`: a candidata que o Talentum
  // expirou vai para REJECTED, com motivo TALENTUM_EXPIRED (`applyExpiredTransition`).
  return funnelStage === 'NOT_QUALIFIED' || funnelStage === 'EXPIRED' ? 'REJECTED' : funnelStage;
}

/**
 * Transição NOT_QUALIFIED do webhook: encuadre RECHAZADO + WJA REJECTED + eventos AUDIT-ONLY (nascem `processed`:
 * sem consumidor, portanto sem mensagem). `funnelStage` é o ORIGINAL (NOT_QUALIFIED) para identificar a transição;
 * `previousStage` = etapa do WJA antes do upsert (já REJECTED → não repete).
 */
export async function applyNotQualifiedTransition(
  client: Queryable, workerId: string, jobPostingId: string, funnelStage: string, previousStage: string | null,
  prescreeningId?: string,
): Promise<boolean> {
  if (funnelStage !== 'NOT_QUALIFIED' || previousStage === 'REJECTED') return false;
  // F3: etapa humana ACIMA de QUALIFIED (SELECTED/QRT) fica com a operação — o card mostra o veredito
  // (talentum_prescreenings), mas WJA e encuadre não mudam e não nasce o evento auto_not_qualified. Fonte única da
  // ordem: `funnel_stage_precedence` (mig 477), a mesma do upsert; etapa desconhecida (-1) segue rebaixando como antes.
  if (previousStage !== null) {
    const above = await client.query(
      `SELECT funnel_stage_precedence($1) > funnel_stage_precedence('QUALIFIED') AS above`, [previousStage],
    );
    if (above.rows[0]?.above === true) return false;
  }

  await client.query(
    `UPDATE encuadres
     SET resultado = 'RECHAZADO', rejection_reason_category = 'TALENTUM_NOT_QUALIFIED', updated_at = NOW()
     WHERE worker_id = $1 AND job_posting_id = $2 AND resultado IS NULL`,
    [workerId, jobPostingId],
  );
  await client.query(
    `INSERT INTO domain_events (event, payload, status, processed_at) VALUES ('funnel_stage.not_qualified', $1::jsonb, 'processed', NOW())`,
    [JSON.stringify({ workerId, jobPostingId })],
  );
  await client.query(
    `UPDATE worker_job_applications
     SET application_funnel_stage = 'REJECTED', updated_at = NOW()
     WHERE worker_id = $1 AND job_posting_id = $2`,
    [workerId, jobPostingId],
  );
  await client.query(
    `INSERT INTO domain_events (event, payload, status, processed_at) VALUES ('funnel_stage.rejected', $1::jsonb, 'processed', NOW())`,
    [JSON.stringify({ workerId, jobPostingId, prescreeningId: prescreeningId ?? null, source: 'auto_not_qualified' })],
  );
  return true;
}

/** Motivo da trilha (`app.move_reason`, lido pelo gatilho da migration 478) e do encuadre para a expiração. */
export const PRESCREENING_EXPIRED_REASON = 'TALENTUM_EXPIRED';

/**
 * Transição EXPIRED do webhook (D626): o Talentum expirou a candidata sem veredito. Molde de `applyNotQualifiedTransition`
 * (mesma guarda de etapa, mesmos eventos AUDIT-ONLY que nascem `processed`: sem consumidor, portanto sem mensagem ao
 * prestador), com `rejection_reason_category = 'TALENTUM_EXPIRED'` e `source: 'auto_expired'`.
 * `funnelStage` é o ORIGINAL (EXPIRED); `previousStage` = etapa do WJA antes do upsert (já REJECTED → não repete).
 * Só etapa ≤ QUALIFIED (ordem da `funnel_stage_precedence`, a mesma do upsert): SELECTED/QRT ficam com a operação.
 * A guarda de "última movimentação humana" roda ANTES do upsert (`evaluateFunnelGuard`): depois dele a última linha da
 * trilha já seria a do próprio upsert. O `reason_category` da trilha NÃO sai daqui: o gatilho o lê de
 * `app.move_reason` no momento do upsert (P4), que o chamador carimba antes dele com `PRESCREENING_EXPIRED_REASON`.
 */
export async function applyExpiredTransition(
  client: Queryable, workerId: string, jobPostingId: string, funnelStage: string, previousStage: string | null,
  prescreeningId?: string,
): Promise<boolean> {
  if (funnelStage !== 'EXPIRED' || previousStage === 'REJECTED') return false;
  if (previousStage !== null) {
    const above = await client.query(
      `SELECT funnel_stage_precedence($1) > funnel_stage_precedence('QUALIFIED') AS above`, [previousStage],
    );
    if (above.rows[0]?.above === true) return false;
  }

  await client.query(
    `UPDATE encuadres
     SET resultado = 'RECHAZADO', rejection_reason_category = '${PRESCREENING_EXPIRED_REASON}', updated_at = NOW()
     WHERE worker_id = $1 AND job_posting_id = $2 AND resultado IS NULL`,
    [workerId, jobPostingId],
  );
  await client.query(
    `UPDATE worker_job_applications
     SET application_funnel_stage = 'REJECTED', updated_at = NOW()
     WHERE worker_id = $1 AND job_posting_id = $2`,
    [workerId, jobPostingId],
  );
  await client.query(
    `INSERT INTO domain_events (event, payload, status, processed_at) VALUES ('funnel_stage.rejected', $1::jsonb, 'processed', NOW())`,
    [JSON.stringify({ workerId, jobPostingId, prescreeningId: prescreeningId ?? null, source: 'auto_expired' })],
  );
  return true;
}

/** Vereditos positivos do Talentum que o card espelha (os dois têm etapa própria no funil). */
const POSITIVE_VERDICT_STAGES: readonly string[] = ['QUALIFIED', 'IN_DOUBT'];

/**
 * Ator que a trilha grava quando o Talentum avisa uma mudança MANUAL (decisão humana da recrutadora, no painel do
 * Talentum; spec 095 §3.4). Vira `changed_by` via `app.current_uid`. NÃO é automático, por desenho.
 */
export const PRESCREENING_MANUAL_ACTOR_ID = 'talentum:manual';

/** Ator automático da trilha: vazio/NULL (webhook) ou `system:<nome>` (script). uid humano e `talentum:manual` = nunca automático. */
export const isAutomaticActor = (changedBy: string | null | undefined): boolean => {
  const by = changedBy ?? '';
  return by === '' || by.startsWith('system:');
};

/** Movimento humano NOSSO (staff/Luz/prestador...): nem automático, nem o ator `talentum:manual`. */
export const isOurHumanActor = (changedBy: string | null | undefined): boolean =>
  !isAutomaticActor(changedBy) && changedBy !== PRESCREENING_MANUAL_ACTOR_ID;

/** Vereditos do `ANALYZED` que o espelho grava no lugar de 'ANALYZED' (PENDING não é veredito). */
const VERDICT_LABELS: readonly string[] = ['QUALIFIED', 'NOT_QUALIFIED', 'IN_DOUBT'];

/**
 * Mudança MANUAL no Talentum (spec 095 §3.4). O contrato do Ioni NÃO está confirmado; aceita as formas do desenho:
 *  1. marcador explícito `data.response.source === 'MANUAL'` (o subtype próprio entra aqui quando o Ioni o nomear);
 *  2. sem marcador: `ANALYZED` com `statusLabel` ≠ veredito JÁ gravado no espelho (a análise automática emite um
 *     veredito só por resposta, então um segundo, diferente, é reclassificação humana). Risco aceito em §14.
 * `storedStatus` = `talentum_prescreenings.status` ANTES deste evento (null se o card é novo).
 */
export function detectManualChange(
  payload: { subtype: string; data: { response: { statusLabel?: string; source?: string } } },
  storedStatus: string | null | undefined,
): boolean {
  if (payload.data.response.source === 'MANUAL') return true;
  if (payload.subtype === 'STATUS_CHANGED') return true; // mudança de status no painel é manual por definição
  const label = payload.data.response.statusLabel;
  return (
    payload.subtype === 'ANALYZED' &&
    !!label && VERDICT_LABELS.includes(label) &&
    !!storedStatus && VERDICT_LABELS.includes(storedStatus) &&
    label !== storedStatus
  );
}

/**
 * Última linha da trilha de etapa do WJA (`changed_by` de quem mexeu por último). `exists:false` = sem WJA/sem trilha.
 * Só lê; o `changed_by` é o uid/ator, nunca dado pessoal.
 */
export async function lastTrailActor(
  client: Queryable, workerId: string, jobPostingId: string,
): Promise<{ exists: boolean; changedBy: string | null }> {
  const r = await client.query(
    `SELECT h.changed_by
       FROM worker_job_application_stage_history h
       JOIN worker_job_applications a ON a.id = h.application_id
      WHERE a.worker_id = $1 AND a.job_posting_id = $2 AND h.field_name = 'application_funnel_stage'
      ORDER BY h.created_at DESC, h.id DESC
      LIMIT 1`,
    [workerId, jobPostingId],
  );
  const row = r.rows[0];
  return row ? { exists: true, changedBy: (row.changed_by as string | null) ?? null } : { exists: false, changedBy: null };
}

/**
 * O que a última movimentação da candidatura permite fazer com este evento (decisão 6 e "não reverter manual"):
 *  - 'HUMAN_CONFLICT': evento MANUAL do Talentum, mas a última linha é de uid humano NOSSO → só o espelho muda e o
 *    chamador avisa `CONFLITO_HUMANO` (o movimento nosso vence; a coordenação resolve pelo card);
 *  - 'AFTER_MANUAL': evento AUTOMÁTICO e a última linha é `talentum:manual` → só o espelho muda: WJA e encuadre ficam
 *    (uma decisão manual nunca é desfeita por evento automático);
 *  - 'HUMAN_LAST': EXPIRAÇÃO (evento automático) e a última linha é de movimento humano nosso → só o espelho muda: o
 *    Talentum expirar a candidata não desfaz o que a coordenação fez (D626: "última movimentação não humana");
 *  - null: segue o fluxo normal.
 */
export type FunnelGuard = 'HUMAN_CONFLICT' | 'AFTER_MANUAL' | 'HUMAN_LAST' | null;

export async function evaluateFunnelGuard(
  client: Queryable, workerId: string, jobPostingId: string, manual: boolean, funnelStage?: string,
): Promise<FunnelGuard> {
  const last = await lastTrailActor(client, workerId, jobPostingId);
  if (!last.exists) return null;
  if (manual) return isOurHumanActor(last.changedBy) ? 'HUMAN_CONFLICT' : null;
  if (last.changedBy === PRESCREENING_MANUAL_ACTOR_ID) return 'AFTER_MANUAL';
  return funnelStage === 'EXPIRED' && isOurHumanActor(last.changedBy) ? 'HUMAN_LAST' : null;
}

/**
 * Caminho inverso de `applyNotQualifiedTransition`: o Talentum é a fonte da verdade do card, então um veredito
 * POSITIVO (QUALIFIED/IN_DOUBT) que chega para uma candidatura cujo REJECTED veio da rejeição AUTOMÁTICA do próprio
 * Talentum desfaz essa rejeição. O upsert do WJA ("etapa não regride", `funnel_stage_precedence`: REJECTED=7 > QUALIFIED=5)
 * deixaria o card preso em Rechazados.
 *
 * "Automática" = as DUAS provas, lidas do que já está gravado (sem migration):
 *  1. a ÚLTIMA linha da trilha `worker_job_application_stage_history` é um REJECTED com `changed_by` vazio ou `system:<nome>` (script) — o gatilho
 *     (mig 478) grava `app.current_uid`; o webhook roda fora de `withActorContext`, então NULL/''; "Mover a…" humano
 *     grava o uid de quem moveu, e qualquer movimento humano posterior vira a última linha (a rejeição humana NUNCA é revertida);
 *  2. existe o evento `funnel_stage.rejected` com `source = 'auto_not_qualified'` (gravado por `applyNotQualifiedTransition`)
 *     ou `'auto_expired'` (gravado por `applyExpiredTransition`; decisão 8: expirado que depois recebe veredito positivo volta sozinho);
 *     OU essa mesma última linha tem `old_value = 'NOT_QUALIFIED'` (lote da migration 191, que não gravou o evento).
 * Sem a 1 e a 2, não toca em nada. O encuadre só perde o resultado se ainda for o RECHAZADO/TALENTUM_NOT_QUALIFIED ou
 * RECHAZADO/TALENTUM_EXPIRED que a rejeição automática pôs. Evento de auditoria nasce `processed` (sem consumidor: nenhuma mensagem ao prestador).
 * Chamar DEPOIS do upsert do WJA, com a `previousStage` que ele devolveu, na mesma transação.
 */
export async function revertAutoRejectionOnPositiveVerdict(
  client: Queryable, workerId: string, jobPostingId: string, funnelStage: string, previousStage: string | null,
  prescreeningId?: string,
): Promise<boolean> {
  if (previousStage !== 'REJECTED' || !POSITIVE_VERDICT_STAGES.includes(funnelStage)) return false;

  const last = await client.query(
    `SELECT h.old_value, h.new_value, h.changed_by
       FROM worker_job_application_stage_history h
       JOIN worker_job_applications a ON a.id = h.application_id
      WHERE a.worker_id = $1 AND a.job_posting_id = $2 AND h.field_name = 'application_funnel_stage'
      ORDER BY h.created_at DESC, h.id DESC
      LIMIT 1`,
    [workerId, jobPostingId],
  );
  const row = last.rows[0];
  if (!row || row.new_value !== 'REJECTED' || !isAutomaticActor(row.changed_by)) return false;

  // Prova alternativa (decisão 8, spec 111): só o veredito do Talentum escrevia a etapa NOT_QUALIFIED; o lote da migration 191
  // (35 linhas, 25/05) a converteu em REJECTED sem gravar o evento. Autor vazio SOZINHO não prova (QUALIFIED→REJECTED sem autor existe).
  const viaTrail = row.old_value === 'NOT_QUALIFIED';
  if (!viaTrail) {
    const auto = await client.query(
      `SELECT 1 FROM domain_events
        WHERE event = 'funnel_stage.rejected'
          AND payload->>'workerId' = $1 AND payload->>'jobPostingId' = $2
          AND payload->>'source' IN ('auto_not_qualified', 'auto_expired')
        LIMIT 1`,
      [workerId, jobPostingId],
    );
    if (auto.rows.length === 0) return false;
  }

  await client.query(
    `UPDATE worker_job_applications
        SET application_funnel_stage = $3, updated_at = NOW()
      WHERE worker_id = $1 AND job_posting_id = $2 AND application_funnel_stage = 'REJECTED'`,
    [workerId, jobPostingId, funnelStage],
  );
  await client.query(
    `UPDATE encuadres
        SET resultado = NULL, rejection_reason_category = NULL, updated_at = NOW()
      WHERE worker_id = $1 AND job_posting_id = $2
        AND resultado = 'RECHAZADO' AND rejection_reason_category IN ('TALENTUM_NOT_QUALIFIED', '${PRESCREENING_EXPIRED_REASON}')`,
    [workerId, jobPostingId],
  );
  await client.query(
    `INSERT INTO domain_events (event, payload, status, processed_at) VALUES ('funnel_stage.rejection_reverted', $1::jsonb, 'processed', NOW())`,
    [JSON.stringify({ workerId, jobPostingId, prescreeningId: prescreeningId ?? null, toStage: funnelStage, source: 'talentum' })],
  );
  return true;
}

export type InsertPrescreeningWorkerResult =
  | { kind: 'CREATED'; id: string }
  | { kind: 'COLLISION' }
  | { kind: 'ERROR'; message: string };

/**
 * Auto-create do worker do webhook (INSERT INCOMPLETE_REGISTER, auth_uid sintético `talentum_<profileId>`).
 * 23505 → COLLISION (o chamador decide: o webhook resolve o dono existente; o script lista e não insiste).
 * Qualquer outra falha → ERROR com a causa SEM PII (code/constraint do pg, ou a mensagem de erro nosso).
 */
export async function insertPrescreeningWorker(
  db: Queryable, profile: { id: string; email: string; phoneNumber: string },
): Promise<InsertPrescreeningWorkerResult> {
  const phone = normalizePhoneAR(profile.phoneNumber) || null;
  const authUid = `talentum_${profile.id}`;
  try {
    const result = await db.query(
      `INSERT INTO workers (auth_uid, email, phone, status, country)
       VALUES ($1, $2, $3, 'INCOMPLETE_REGISTER', 'AR')
       RETURNING id`,
      [authUid, profile.email, phone],
    );
    return { kind: 'CREATED', id: result.rows[0].id };
  } catch (err: unknown) {
    const pgErr = err as { code?: string; message?: string; constraint?: string };
    if (pgErr.code === '23505') return { kind: 'COLLISION' };
    // Erro do pg: só code/constraint (a mensagem pode ecoar valor). Erro nosso: a mensagem.
    const cause = pgErr.code
      ? [`code=${pgErr.code}`, pgErr.constraint ? `constraint=${pgErr.constraint}` : null].filter(Boolean).join(' ')
      : (pgErr.message ?? String(err)).split('\n')[0];
    return { kind: 'ERROR', message: cause };
  }
}
