import { Request, Response } from 'express';
import { vacancyStatusOf, sendVacancyDeBajaReadOnly } from './vacancyDeBajaGuard';
import { Pool } from 'pg';
import { z } from 'zod';
import { DatabaseConnection } from '@shared/database/DatabaseConnection';
import { withActorContext } from '@shared/database/actorContext';
import { excludeDisabledWorkersSql } from '@shared/database/activeWorkerFilter';
import { sameRealmAsVacancySql } from '@shared/database/testRealmSql';
import { aptoMissingWhenBlockedSql, aptoWhenCompletedSql } from '@shared/database/workerAptoSql';
import { KMSEncryptionService } from '@shared/security/KMSEncryptionService';
import { reportError } from '@shared/logging';
import { PgReguaSignalStore } from '@modules/regua/infrastructure/PgReguaSignalStore';
import { toKanbanReguaSignal, type KanbanReguaSignal } from '@modules/regua/interfaces/reguaSignalDto';
import {
  assertWorkerApto,
  assertWorkerCanApply,
  WorkerNotEligibleError,
} from '../../domain/WorkerApplicationEligibility';
import { BlockedApplicationQueryRepository, wjaSupersededByBlockedSql } from '../../infrastructure/BlockedApplicationQueryRepository';
import { BlockedApplicationRepository } from '../../infrastructure/BlockedApplicationRepository';
import { APTO_REQUIRED_TARGET_STAGES, deriveKanbanColumn, kanbanColumnForBlocked, KanbanColumn } from '../../domain/kanbanColumn';
import {
  interviewScheduleSchema,
  INTERVIEW_DATE_RESOLVED_SQL,
  INTERVIEW_TIME_RESOLVED_SQL,
} from '../../domain/interviewSchedule';
import { prescreeningBadge } from '../../domain/prescreeningBadge';
import { latestPrescreeningSessionIdSql } from '../../infrastructure/prescreeningSessionSql';
import { REJECTION_REASON_CATEGORIES } from '../../domain/Encuadre';
import { cellsOfRequest, projectWorkerFields, NOME_REDIGIDO, podeVerCandidatoDoMatch } from '@modules/identity/permissions';
import { emitirTrilhaDeContato } from '@shared/audit/contactAccessFromRequest';
import { RESEND_COOLDOWN_HOURS, resendCooldownUntilSql } from '../../../notification/application/VacancyInviteGuard';
import { PubSubClient } from '@shared/events/PubSubClient';
import { MOVABLE_FUNNEL_STAGES, isMovableFunnelStage } from '../../application/FunnelStageEventEmitter';
import { moveApplicationStage } from '../../application/moveApplicationStage';
import { publishStageEvent } from '../../application/publishStageEvent';
import { activeEnquadreParticipationSql } from '../../infrastructure/activeEnquadreParticipation';
import { candidateDistanceKmSql } from '../../infrastructure/candidateDistanceSql';
import {
  MoveReasonRequiredError,
  MoveReasonInvalidError,
  CompletedNotReachedError,
  COMPLETED_NOT_REACHED_BODY,
  compatibleMoveRefusal,
  CompatibleReadOnlyError,
  type CompatibleRefusal,
} from '../../domain/moveReason';

/**
 * Papel opcional ao mover para SELECTED (feature "Equipe Armada").
 * TITULAR=titular, RAPID_RESPONSE=substituto. Ausente = fica pendente de
 * classificação (bucket PENDENTE_CLASSIFICACAO no dashboard de gestão).
 */
const encuadreRoleSchema = z.enum(['TITULAR', 'RAPID_RESPONSE']);

/**
 * 422 `COMPATIBLE_READ_ONLY` — corpo montado uma única vez (achado 🟡-7 do gate parcial 1:
 * o mesmo objeto de 5 campos era escrito duas vezes em `moveEncuadre`, uma para a recusa
 * de ENTRADA em Compatíveis — antes de qualquer query — e outra para a recusa de SAÍDA
 * rumo a Invitados sem envio, capturada no catch de `CompatibleReadOnlyError`). Contrato
 * da resposta inalterado: `{ success:false, error:'compatible_read_only',
 * code:'COMPATIBLE_READ_ONLY', reason }`.
 */
function sendCompatibleReadOnly(res: Response, reason: CompatibleRefusal): void {
  res.status(422).json({
    success: false,
    error: 'compatible_read_only',
    code: 'COMPATIBLE_READ_ONLY',
    reason,
  });
}

/**
 * WJAFunnelController
 *
 * Kanban funnel endpoints for vacancy WJA management.
 * Dashboard endpoints (coordinator-capacity, alerts, conversion-by-channel)
 * live in EncuadreDashboardController.
 *
 * - GET  /api/admin/vacancies/:id/funnel  — WJAs grouped by stage
 * - PUT  /api/admin/encuadres/:id/move    — move WJA in kanban
 *
 * Renamed from EncuadreFunnelController in F7.a (migration 194).
 * WJA is the canonical entity; encuadre is enrichment data only.
 *
 * Migration 230 (2026-06-26): Kanban redesign
 *   - INITIATED column removed (stage renamed to PRE_SCREENING in DB)
 *   - PRE_SCREENING column added (Talentum entry point)
 *   - INICIADO column added: INVITED+source='manual' WJAs
 *
 * Feature BLOQUEADO (2026-07-03): tentativas negadas (dispensadas ou não) →
 * Rejeitados, D433 (worker_blocked_applications cards não promovidas caem em
 * kanbanColumnForBlocked). Promoted (worker completed registration)
 * blocked attempts stop appearing here and become real WJA cards in INICIADO
 * (see PromoteBlockedApplicationsUseCase).
 */
export class WJAFunnelController {
  private db: Pool;
  private pubsub: PubSubClient;
  private blockedRepo: BlockedApplicationQueryRepository;
  private blockedWriteRepo: BlockedApplicationRepository;
  private reguaSignals: PgReguaSignalStore;

  constructor() {
    this.db = DatabaseConnection.getInstance().getPool();
    this.pubsub = new PubSubClient();
    this.blockedRepo = new BlockedApplicationQueryRepository();
    this.blockedWriteRepo = new BlockedApplicationRepository();
    this.reguaSignals = new PgReguaSignalStore(this.db);
  }

  /**
   * Spec 123 T061 (DF-14): sinais ABERTOS da régua por AT, para o chip do card. Não move coluna. Falha de leitura não derruba o
   * Kanban: sem chip e erro reportado (só o nome — a mensagem do banco pode ecoar dado pessoal).
   */
  private async reguaSignalsByWorker(vacancyId: string): Promise<Map<string, KanbanReguaSignal[]>> {
    const byWorker = new Map<string, KanbanReguaSignal[]>();
    try {
      for (const s of await this.reguaSignals.listOpenForVacancy(vacancyId)) {
        byWorker.set(s.workerId, [...(byWorker.get(s.workerId) ?? []), toKanbanReguaSignal(s)]);
      }
    } catch (err) {
      const failure = new Error('ReguaSignalsReadFailed');
      failure.name = err instanceof Error ? err.name : 'Error';
      reportError(failure, { source: 'WJAFunnelController:getEncuadreFunnel', vacancyId });
      byWorker.clear();
    }
    return byWorker;
  }

  /**
   * GET /api/admin/vacancies/:id/funnel
   *
   * Returns all worker_job_applications for a vacancy grouped by funnel stage.
   * WJA is the primary source; encuadre is joined LATERAL (optional) to enrich
   * cards that already have one. Orphan WJAs (no encuadre) are now visible.
   *
   * Card identifier: wja.id (always present). encuadreId: e.id (null for orphans).
   *
   * Columns (Migration 230 + feature BLOQUEADO):
   *   INVITED    — WJA stage=INVITED, source != 'manual' (auto-invite system)
   *   REJECTED   — inclui tentativas negadas DISPENSADAS não promovidas (D474)
   *   INICIADO   — WJA stage=INVITED + source='manual' (postulação real) + tentativas negadas ativas (D474)
   *   PRE_SCREENING — WJA stage=PRE_SCREENING (antigo INITIATED)
   *   IN_PROGRESS, COMPLETED, SELECTED, REJECTED — inalterados
   */
  async getEncuadreFunnel(req: Request, res: Response): Promise<void> {
    try {
      const { id } = req.params;

      const [result, blockedAttempts] = await Promise.all([
        this.db.query(
          `SELECT
             wja.id,
             wja.worker_id,
             w.first_name_encrypted,
             w.last_name_encrypted,
             COALESCE(w.phone, e.worker_raw_phone) AS worker_phone,
             e.occupation_raw,
             -- Resolução das duas fontes num helper único (domain/interviewSchedule), agora no
             -- fuso da OPERAÇÃO e não em UTC: entrevista às 21h em Buenos Aires é meia-noite
             -- UTC e aparecia no dia seguinte. Sem impacto retroativo: interview_datetime
             -- está em 0 de 13.046 linhas hoje; só o legado (date puro) alimenta a tela.
             ${INTERVIEW_DATE_RESOLVED_SQL} AS interview_date,
             ${INTERVIEW_TIME_RESOLVED_SQL} AS interview_time,
             COALESCE(wja.interview_meet_link, e.meet_link) AS meet_link,
             e.resultado,
             e.attended,
             e.rejection_reason_category,
             e.rejection_reason,
             e.redireccionamiento,
             e.id AS encuadre_id,
             wja.match_score,
             wja.interview_response,
             wja.acquisition_channel,
             wja.application_funnel_stage AS funnel_stage,
             wja.source,
             wja.messaged_at,
             -- Spec 067: o apto (fn_worker_is_apto) só é lido para etapa de Completado; as outras vêm NULL.
             -- Completado sem apto cai em BLOQUEADO (deriveKanbanColumn).
             ${aptoWhenCompletedSql('wja.application_funnel_stage', 'wja.worker_id')} AS worker_apto,
             -- O que falta para o apto, só no card que vai a Bloqueados: a operadora vê o motivo no card.
             ${aptoMissingWhenBlockedSql('wja.application_funnel_stage', 'wja.worker_id')} AS worker_apto_missing,
             -- D200.1: quando a janela de reenvio (MANUAL_RESEND_COOLDOWN_HOURS) abre de novo
             -- para este worker×vaga, ou NULL se o "Reenviar" está livre. MESMA expressão que
             -- o guard usa para o 422 — o card desabilita o botão antes do clique.
             ${resendCooldownUntilSql('wja.worker_id', 'wja.job_posting_id', '$2')} AS resend_blocked_until,
             -- DF-9: o selo é derivado em prescreeningBadge() (domain); aqui só as colunas que ele lê.
             tpl.status AS talentum_latest_status,
             tpl.updated_at AS talentum_latest_updated_at,
             (SELECT MAX(r.received_at) FROM prescreening_event_receipt r
               WHERE r.worker_id = wja.worker_id AND r.job_posting_id = wja.job_posting_id) AS service_receipt_at,
             svs.completed AS service_session_completed,
             svs.verdict AS service_session_verdict,
             (SELECT COUNT(*)::int FROM wja_contact_notes cn
              WHERE cn.worker_id = wja.worker_id AND cn.job_posting_id = wja.job_posting_id) AS contact_notes_count,
             -- "Levantou a mão": o PRÓPRIO prestador entrou nesta vaga pelo link
             -- público (track-channel → ator worker_self: no trigger, D95). Sem
             -- este sinal o card fica idêntico a um convite frio e a pessoa espera
             -- em silêncio (caso Carina: 14 vagas em 3 semanas, ninguém falou com ela).
             -- NULL = não sabemos: a autoria só é gravada desde 06/08.
             -- The prescreening WITHDRAWN receipt also stamps worker_self: but it is the
             -- transition TO REJECTED: a withdrawal is not an application, so it does not count.
             (SELECT h.created_at::text FROM worker_job_application_stage_history h
              WHERE h.application_id = wja.id AND h.changed_by LIKE 'worker_self:%'
                AND h.new_value <> 'REJECTED'
              ORDER BY h.created_at ASC LIMIT 1) AS self_applied_at,
             -- PEND-14/DEC-12: último template enfileirado POR ETAPA para esta candidatura
             -- (o card mostra "Último mensaje: <template> · <data>", trilha de medição Luz × humano).
             (SELECT json_build_object('stage', l.stage, 'templateSlug', l.template_slug, 'at', l.created_at)
              FROM funnel_stage_message_log l
              WHERE l.worker_id = wja.worker_id AND l.job_posting_id = wja.job_posting_id AND l.status = 'queued'
              ORDER BY l.created_at DESC LIMIT 1) AS last_stage_message,
             -- Spec 052: convocação ATIVA do par num evento de enquadre (etiqueta "Convocado · dd/mm hh:mm").
             conv.starts_at AS convocation_starts_at,
             conv.worker_response AS convocation_worker_response,
             -- Spec 052: código do evento (não cancelado) em que o par foi marcado — só para Selecionados / Resposta rápida.
             CASE WHEN wja.application_funnel_stage IN ('SELECTED', 'QUICK_RESPONSE_TEAM') THEN
               (SELECT ev.event_code FROM enquadre_event_participants ep
                  JOIN enquadre_events ev ON ev.id = ep.event_id
                 WHERE ep.worker_id = wja.worker_id AND ep.job_posting_id = wja.job_posting_id
                   AND ev.status <> 'cancelled'
                   AND (ep.released_at IS NULL OR ep.outcome IN ('selected', 'quick_response'))
                 ORDER BY ev.starts_at DESC LIMIT 1)
             END AS enquadre_origin_code,
             wsa.work_zone,
             ${candidateDistanceKmSql('wja.worker_id', 'wja.job_posting_id')} AS distance_km
           FROM worker_job_applications wja
           LEFT JOIN workers w ON w.id = wja.worker_id
           -- Spec 119 §9.2: startsAt e workerResponse da MESMA linha (convocação ativa mais recente), não dois subselects.
           LEFT JOIN LATERAL (
             SELECT tp.status, tp.updated_at FROM talentum_prescreenings tp
              WHERE tp.worker_id = wja.worker_id AND tp.job_posting_id = wja.job_posting_id
              ORDER BY tp.updated_at DESC LIMIT 1
           ) tpl ON TRUE
           -- Spec 120 (paridade do selo): a sessão MAIS RECENTE do serviço para o par — já concluída? com veredito final?
           -- Por sessão, não por tipo do último recibo: COMPLETED e ANALYZED têm o mesmo occurred_at e chegam em qualquer ordem.
           LEFT JOIN LATERAL (
             SELECT bool_or(r.event_type = 'COMPLETED') AS completed,
                    max(r.verdict) FILTER (WHERE r.event_type = 'ANALYZED' AND r.verdict <> 'PENDING') AS verdict
               FROM prescreening_event_receipt r
              WHERE r.session_id = ${latestPrescreeningSessionIdSql('wja.worker_id', 'wja.job_posting_id')}
           ) svs ON TRUE
           LEFT JOIN LATERAL (
             SELECT ev.starts_at, ep.worker_response FROM enquadre_event_participants ep
               JOIN enquadre_events ev ON ev.id = ep.event_id
              WHERE ep.worker_id = wja.worker_id AND ep.job_posting_id = wja.job_posting_id AND ${activeEnquadreParticipationSql('ep')}
              ORDER BY ev.starts_at DESC LIMIT 1
           ) conv ON TRUE
           LEFT JOIN LATERAL (
             SELECT id, worker_raw_name, worker_raw_phone, occupation_raw,
                    interview_date, interview_time, meet_link, resultado, attended,
                    rejection_reason_category, rejection_reason, redireccionamiento
             FROM encuadres
             WHERE worker_id = wja.worker_id AND job_posting_id = wja.job_posting_id
             ORDER BY created_at DESC
             LIMIT 1
           ) e ON true
           -- Uma área por WJA (043 A4): com a junção direta, quem tem 2+ áreas duplicava o
           -- card e o total do funil passava o counts.columns da funnel-table. Convenção do repo
           -- (BackfillWorkerMirrorUseCase): a mais antiga é a principal; o id desempata.
           LEFT JOIN LATERAL (
             SELECT work_zone
             FROM worker_service_areas
             WHERE worker_id = wja.worker_id AND deleted_at IS NULL
             ORDER BY created_at ASC, id ASC
             LIMIT 1
           ) wsa ON true
           WHERE wja.job_posting_id = $1
             -- worker que deu baixa na conta não pode aparecer no kanban da vaga
             -- (mesmo recorte de FunnelTableRepository/VacancyMatchController)
             AND ${excludeDisabledWorkersSql('w')}
             AND ${sameRealmAsVacancySql('wja.worker_id', 'wja.job_posting_id')}
             -- M6b (D474): o convite do sistema some quando o par tem tentativa bloqueada;
             -- o card que fica é o bloqueado (blockedAttempts), em Iniciados.
             AND NOT ${wjaSupersededByBlockedSql('wja')}
           ORDER BY wja.updated_at DESC NULLS LAST, wja.created_at DESC`,
          [id, RESEND_COOLDOWN_HOURS],
        ),
        this.blockedRepo.listByVacancy(id),
      ]);

      // Colunas do Kanban — classificação 100% baseada em application_funnel_stage
      // Migration 230: INITIATED removido → PRE_SCREENING + INICIADO adicionados
      // Feature BLOQUEADO: tentativas negadas → Iniciados (dispensadas → Rejeitados), D474
      const stages: Record<string, unknown[]> = {
        COMPATIBLE: [], // Fase 5 (D432): candidato do match nunca mensageado
        INVITED: [],
        INICIADO: [],       // INVITED+source='manual' — postulação real, não-bloqueada
        PRE_SCREENING: [],  // Antigo INITIATED — entrou no formulário Talentum
        IN_PROGRESS: [],
        BLOQUEADO: [],      // spec 067: etapa de Completado, prestador NÃO apto (documentos sem validação)
        COMPLETED: [],      // agrupa COMPLETED + QUALIFIED + IN_DOUBT (tag diferencia)
        SELECTED: [],
        QUICK_RESPONSE_TEAM: [], // Fase 4 (D430) — destino do arrasto manual, entrada do quadro C
        REJECTED: [],
      };

      const kms = new KMSEncryptionService();
      // F2/C3: a célula decide ANTES do KMS, nos DOIS sítios desta rota (cards
      // de WJA e cards de tentativa bloqueada). `cells === null` = o engine não
      // decidiu nesta request → a projeção devolve o que a rota já devolvia
      // (D113). NUNCA `?? []` aqui: `[]` redigiria o Kanban inteiro.
      const cells = cellsOfRequest(req);

      // Decrypt WJA names + blocked worker names em paralelo no controller (não no repo)
      const [visiveisWja, decryptedBlockedNames] = await Promise.all([
        Promise.all(result.rows.map(async (row): Promise<{
          name: string;
          phone: string | null;
          column: KanbanColumn;
          matchRedigido: boolean;
        }> => {
          // Fase 5 (D432): a coluna decide ANTES da projeção — Compatíveis sem
          // `match:read` nem chama projectWorkerFields (zero KMS), mesmo padrão
          // do F2/C3 pra worker_contact:read.
          const column = deriveKanbanColumn(
            row.funnel_stage as string | null,
            row.source as string | null,
            row.messaged_at as string | Date | null,
            (row.worker_apto as boolean | null) ?? null,
          );
          if (column === 'COMPATIBLE' && !podeVerCandidatoDoMatch(cells)) {
            return { name: NOME_REDIGIDO, phone: null, column, matchRedigido: true };
          }
          // O TELEFONE entra aqui junto do nome. Ele já vem em texto claro do
          // SQL (COALESCE(w.phone, e.worker_raw_phone)) e por isso não custa
          // KMS nenhum — se ficasse fora da projeção, sairia redigindo o nome e
          // entregando o telefone, que é o mesmo dado de contato.
          const visivel = await projectWorkerFields(cells, {
            firstNameEncrypted: row.first_name_encrypted,
            lastNameEncrypted: row.last_name_encrypted,
            phone: (row.worker_phone as string | null) ?? null,
          }, kms);
          // O pseudônimo é para "autorizado e sem nome"; a redação já tem texto
          // próprio e não pode ser sobrescrita por ele.
          const wid = row.worker_id as string | null;
          const name = visivel.name
            ?? (wid ? `Worker #${wid.slice(-8)}` : 'Worker sem identificação');
          return { name, phone: visivel.phone ?? null, column, matchRedigido: false };
        })),
        Promise.all(blockedAttempts.map(async (ba): Promise<{ name: string | null; phone: string | null }> => {
          if (!ba.workerId) return { name: null, phone: null };
          // Fetch worker name (encrypted) + phone (plaintext — usado para dedup,
          // ver migrations/023_encrypt_all_pii.sql) para os cards bloqueados
          const workerRow = await this.db.query(
            `SELECT first_name_encrypted, last_name_encrypted, phone FROM workers WHERE id = $1`,
            [ba.workerId],
          );
          if (workerRow.rows.length === 0) return { name: null, phone: null };
          const wr = workerRow.rows[0];
          const visivel = await projectWorkerFields(cells, {
            firstNameEncrypted: wr.first_name_encrypted as string | null,
            lastNameEncrypted: wr.last_name_encrypted as string | null,
            phone: (wr.phone as string | null) ?? null,
          }, kms);
          return { name: visivel.name ?? null, phone: visivel.phone ?? null };
        })),
      ]);

      // C6: a trilha sai com quem teve o contato REVELADO, não com quem a página
      // trouxe. Ator redigido não gera linha — nada foi revelado.
      emitirTrilhaDeContato(
        req,
        result.rows.map((row, i) =>
          visiveisWja[i].name === NOME_REDIGIDO ? null : (row.worker_id as string | null)),
      );

      // Classify WJA rows into kanban columns
      let classifiedCount = 0;
      for (let i = 0; i < result.rows.length; i++) {
        const row = result.rows[i];
        const stage = row.funnel_stage as string | null;
        const { column, matchRedigido } = visiveisWja[i];

        // Fase 5 (D432): Compatíveis (candidato do match nunca mensageado) entra
        // no quadro, mas não conta em "N encuadres" (o subtítulo continua sendo
        // só os WJAs de verdade — D437).
        if (column !== 'COMPATIBLE') {
          classifiedCount++;
        }

        const item = {
          id: row.id,
          // Compatíveis sem `match:read`: sem encuadreId (sem arrasto, sem menu,
          // sem notas) e sem workerId (nada foi revelado — DX-5.7).
          encuadreId: matchRedigido ? null : (row.encuadre_id ?? null),
          workerId: matchRedigido ? null : (row.worker_id ?? null),
          workerName: visiveisWja[i].name,
          missingFields: column === 'BLOQUEADO' ? ((row.worker_apto_missing as string[] | null) ?? []) : undefined,
          workerPhone: visiveisWja[i].phone,
          occupation: row.occupation_raw,
          interviewDate: row.interview_date,
          interviewTime: row.interview_time,
          meetLink: row.meet_link,
          resultado: row.resultado,
          attended: row.attended,
          rejectionReasonCategory: row.rejection_reason_category,
          rejectionReason: row.rejection_reason,
          matchScore: row.match_score,
          interviewResponse: row.interview_response ?? null,
          acquisitionChannel: row.acquisition_channel ?? null,
          talentumStatus: prescreeningBadge({
            source: row.source,
            stage,
            latestTalentumStatus: row.talentum_latest_status,
            latestTalentumUpdatedAt: row.talentum_latest_updated_at,
            serviceReceiptAt: row.service_receipt_at,
            serviceSessionCompleted: row.service_session_completed,
            serviceSessionVerdict: row.service_session_verdict,
          }),
          workZone: row.work_zone,
          distanceKm: row.distance_km == null ? null : Number(row.distance_km),
          redireccionamiento: row.redireccionamiento,
          internalStage: stage ?? null,
          contactNotesCount: Number(row.contact_notes_count ?? 0),
          selfAppliedAt: row.self_applied_at ?? null,
          // Spec 052: derivados no servidor (a tela só mostra). Linha sem as colunas (mock, leitura antiga) = null.
          convocation: row.convocation_starts_at
            ? {
                startsAt: new Date(row.convocation_starts_at as string | Date).toISOString(),
                workerResponse: row.convocation_worker_response === 'confirmed' || row.convocation_worker_response === 'declined'
                  ? row.convocation_worker_response : null,
              }
            : null,
          enquadreOrigin: row.enquadre_origin_code ? { eventCode: row.enquadre_origin_code as string } : null,
          // Último envio de WhatsApp a esta candidatura (manual ou em lote) —
          // o card mostra a data/hora ao lado do botão "Reenviar" (REQ-08).
          lastMessagedAt: row.messaged_at ? new Date(row.messaged_at as string | Date).toISOString() : null,
          // D200.1: motivo pelo qual o "Reenviar" está desabilitado AGORA (null = livre).
          // Só a janela de reenvio é calculada aqui; opt-out/throttle continuam no 422.
          lastStageMessage: (row.last_stage_message as { stage: string; templateSlug: string | null; at: string } | null) ?? null,
          resendBlockedReason: row.resend_blocked_until
            ? { code: 'RESEND_COOLDOWN', until: new Date(row.resend_blocked_until as string | Date).toISOString() }
            : null,
        };

        // Classificação 100% baseada em (stage, source, messagedAt) — SSOT em
        // deriveKanbanColumn (domain/kanbanColumn.ts), compartilhado com a aba de
        // encuadre do worker-detail. `column` já foi calculada acima, junto da
        // projeção (a coluna decide se o nome pode sair).
        stages[column].push(item);
      }

      // Merge blocked attempt cards. Tentativa negada → Iniciados (D474), ou Rejeitados
      // quando dispensada (kanbanColumnForBlocked), como card de bloqueado
      // (não-arrastável, encuadreId null — coerente: um incompleto não pode ter WJA
      // nem andar no funil). listByVacancy já faz NOT EXISTS contra
      // worker_job_applications, então um bloqueado promovido vira WJA real e some
      // daqui automaticamente.
      for (let i = 0; i < blockedAttempts.length; i++) {
        const ba = blockedAttempts[i];
        const blockedWorker = decryptedBlockedNames[i];
        const isDismissed = ba.dismissedAt != null;
        stages[kanbanColumnForBlocked(isDismissed)].push({
          id: ba.id,
          encuadreId: null,
          workerId: ba.workerId ?? null,
          workerName: blockedWorker?.name ?? null,
          workerPhone: blockedWorker?.phone ?? null,
          occupation: null,
          interviewDate: null,
          interviewTime: null,
          meetLink: null,
          resultado: null,
          attended: null,
          // Card rechazado mostra o badge de motivo (mesmo enum do rejeitado normal).
          rejectionReasonCategory: isDismissed ? ba.dismissedReason : null,
          rejectionReason: null,
          matchScore: null,
          interviewResponse: null,
          acquisitionChannel: ba.acquisitionChannel,
          talentumStatus: null,
          workZone: null,
          distanceKm: null,
          redireccionamiento: null,
          internalStage: null,
          // Notas de contato escritas enquanto o card estava bloqueado
          // (migration 235 — chave estável worker_id+job_posting_id).
          contactNotesCount: ba.contactNotesCount,
          // Blocked-specific fields
          isBlocked: true,
          blockedReason: ba.blockedReason,
          missingFields: ba.missingFields,
          attemptCount: ba.attemptCount,
          // Rechazado (soft-dismiss): habilita "voltar a bloqueados" no card em RECHAZADOS.
          isDismissed,
        });
      }

      // Spec 084 (P4): vaga dada de baja abre em LEITURA — o front esconde arrasto/ações e mostra o aviso.
      const vacancyStatus = await vacancyStatusOf(this.db, id);
      const signalsOf = await this.reguaSignalsByWorker(id);
      for (const items of Object.values(stages)) {
        for (const item of items as Array<{ workerId?: string | null; reguaSignals?: KanbanReguaSignal[] }>) {
          item.reguaSignals = (item.workerId && signalsOf.get(item.workerId)) || [];
        }
      }
      res.json({
        success: true,
        data: {
          stages,
          totalEncuadres: classifiedCount, // cards do funil, SEM os de Compatíveis (subtítulo do quadro)
          vacancyStatus,
          readOnly: vacancyStatus === 'DE_BAJA',
        },
      });
    } catch (error) {
      const e = error instanceof Error ? error : new Error(String(error));
      reportError(e, { source: 'WJAFunnelController:getEncuadreFunnel' });
      res.status(500).json({ success: false, error: e.message });
    }
  }

  /**
   * PUT /api/admin/encuadres/:id/move
   *
   * Moves encuadre to a new Kanban column by updating application_funnel_stage.
   * Also syncs encuadre.resultado for terminal states (SELECTED/REJECTED).
   *
   * Body: { targetStage, reasonCategory?, rejectionReason?, role?,
   *         interviewDate?, interviewTime?, interviewMeetLink? }
   *
   * Migration 230: INITIATED replaced by PRE_SCREENING in validStages.
   * INVITED added to validStages — "Invitados" is a droppable column in the kanban
   * (KanbanBoard DROPPABLE_STAGES); its omission here 400'd every drop into it.
   *
   * interviewDate/Time (2026-07-30): o corpo ainda aceita QUANDO a entrevista é (o estágio onde a tela os pedia saiu na spec 052).
   * Até aqui o sistema gravava só que ela foi agendada — por isso lembrete de véspera,
   * lembrete de 5min e marcação de falta nunca dispararam (0 execuções cada). Ambas são
   * OPCIONAIS: "ainda não sei" é caminho válido (design D4), porque bloquear o movimento
   * faria a recrutadora inventar horário para destravar o card.
   *
   * Fase 4 (D430/D434, invariante 11): salto de etapa e entrar/sair de Rejeitados exigem
   * `reasonCategory` — a regra mora em `WF/domain/moveReason.ts` (requiredMoveReason),
   * este método só chama. Sem motivo ou motivo fora da lista do tipo → 422
   * (MOVE_REASON_REQUIRED / MOVE_REASON_INVALID) DENTRO da transação, antes de qualquer
   * escrita — a checagem roda antes do upsert, então nada é gravado quando recusa.
   * `targetStage` aceita QUICK_RESPONSE_TEAM (MOVABLE_FUNNEL_STAGES) — é movível mas não
   * mensageável (DX-4.7): `emitFunnelStageEvent` só roda para as etapas de `isFunnelStage`.
   *
   * Fase 5 (DX-5.5/DX-5.6, D432): Compatíveis é coluna DERIVADA (candidato do match nunca
   * mensageado, `WF/domain/kanbanColumn.ts`) — nunca um valor de `application_funnel_stage`,
   * então nunca é destino MOVÍVEL de verdade. `compatibleMoveRefusal` (`moveReason.ts`) recusa
   * com 422 `COMPATIBLE_READ_ONLY`: entrar em Compatíveis (`targetStage === 'COMPATIBLE'`,
   * checado ANTES de qualquer leitura de banco — nem chega a `isMovableFunnelStage`) e sair de
   * Compatíveis para Invitados por arrasto (virar convidado é ter sido MENSAGEADO, não
   * arrastado — checado DENTRO da transação, com `messaged_at` da origem, antes de
   * `requiredMoveReason`). As demais saídas de Compatíveis (Rejeitados, salto) seguem a regra
   * de motivo de sempre.
   */
  async moveEncuadre(req: Request, res: Response): Promise<void> {
    try {
      const { id } = req.params;
      const { targetStage, reasonCategory, rejectionReason, role } = req.body;

      const schedule = interviewScheduleSchema.safeParse({
        interviewDate: req.body?.interviewDate ?? undefined,
        interviewTime: req.body?.interviewTime ?? undefined,
        interviewMeetLink: req.body?.interviewMeetLink ?? undefined,
      });
      if (!schedule.success) {
        res.status(400).json({
          success: false,
          error: schedule.error.errors[0]?.message ?? 'Dados de agendamento inválidos',
        });
        return;
      }

      // Fase 5 (DX-5.5): Compatíveis nunca é destino de arrasto — checado ANTES de
      // isMovableFunnelStage e antes de qualquer leitura de banco (não é estágio, não há
      // encuadre nem worker a buscar para recusar isto).
      if (compatibleMoveRefusal(null, targetStage) === 'ENTER') {
        sendCompatibleReadOnly(res, 'ENTER');
        return;
      }

      if (!isMovableFunnelStage(targetStage)) {
        res.status(400).json({ success: false, error: `targetStage must be one of: ${MOVABLE_FUNNEL_STAGES.join(', ')}` });
        return;
      }

      // Papel só é aceito ao selecionar; quando presente deve ser válido.
      let selectedRole: 'TITULAR' | 'RAPID_RESPONSE' | null = null;
      if (role !== undefined && role !== null) {
        const parsed = encuadreRoleSchema.safeParse(role);
        if (!parsed.success) {
          res.status(400).json({ success: false, error: "role must be one of: TITULAR, RAPID_RESPONSE" });
          return;
        }
        selectedRole = parsed.data;
      }

      // 1. Busca encuadre para obter worker_id + job_posting_id
      const encuadre = await this.db.query(
        `SELECT e.worker_id, e.job_posting_id, jp.status AS job_posting_status
           FROM encuadres e LEFT JOIN job_postings jp ON jp.id = e.job_posting_id AND jp.deleted_at IS NULL
          WHERE e.id = $1`,
        [id],
      );
      if (encuadre.rowCount === 0) {
        res.status(404).json({ success: false, error: 'Encuadre not found' });
        return;
      }

      const { worker_id: workerId, job_posting_id: jobPostingId, job_posting_status: jobPostingStatus } = encuadre.rows[0];
      if (!workerId || !jobPostingId) {
        res.status(400).json({ success: false, error: 'Encuadre has no linked worker or job posting' });
        return;
      }

      // Spec 084 (P4/R6): vaga dada de baja não recebe movimento no Kanban (só consulta).
      if (jobPostingStatus === 'DE_BAJA') {
        sendVacancyDeBajaReadOnly(res);
        return;
      }

      try {
        // Spec 067 FR-24: arrastar PARA Completado, Seleccionados ou Equipo de Respuesta Rápida exige APTO (documentos
        // obrigatórios validados); os demais destinos seguem no limiar de hoje (`assertWorkerCanApply`).
        if (APTO_REQUIRED_TARGET_STAGES.includes(targetStage)) await assertWorkerApto(this.db, workerId);
        else await assertWorkerCanApply(this.db, workerId);
      } catch (err) {
        if (err instanceof WorkerNotEligibleError) {
          res.status(err.status).json({
            success: false,
            error: 'registration_incomplete',
            code: err.code,
            reason: err.reason,
            workerStatus: err.workerStatus,
          });
          return;
        }
        throw err;
      }

      // 2. A mudança de estágio (upsert + encuadre + evento) mora em `moveApplicationStage`.
      // Roda numa transação ÚNICA que carimba quem moveu o card (o trigger de histórico lê
      // `app.current_uid` — ver actorContext). Recusa do miolo vira erro DENTRO da transação
      // para o ROLLBACK de sempre; o catch abaixo traduz em 422. O evento fica `pending` e é
      // publicado depois do COMMIT.
      const { interviewDate, interviewTime, interviewMeetLink } = schedule.data;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const actorUid = ((req as any).user as { uid?: string } | undefined)?.uid ?? null;
      let stageEventId: string | null = null;
      await withActorContext(this.db, async (client) => {
        const moved = await moveApplicationStage(client, {
          workerId, jobPostingId, encuadreId: id, targetStage, actorUid,
          reasonCategory, rejectionReason, role: selectedRole,
          interviewDate, interviewTime, interviewMeetLink,
        });
        if (!moved.moved) {
          if (moved.code === 'COMPATIBLE_READ_ONLY') throw new CompatibleReadOnlyError(moved.reason);
          if (moved.code === 'COMPLETED_NOT_REACHED') throw new CompletedNotReachedError();
          if (moved.code === 'MOVE_REASON_REQUIRED') throw new MoveReasonRequiredError(moved.reason);
          throw new MoveReasonInvalidError(moved.reason);
        }
        stageEventId = moved.eventId;
      });

      // Depois do COMMIT: o evento já está gravado (pending); a publicação só
      // acelera o processamento — se falhar, a varredura de segurança reprocessa.
      if (stageEventId) await publishStageEvent(this.pubsub, stageEventId, 'WJAFunnelController:moveEncuadre:publish');

      res.json({ success: true, data: { encuadreId: id, targetStage } });
    } catch (error) {
      // Fase 5 (DX-5.6): sair de Compatíveis para Invitados por arrasto — 422 antes dos
      // de motivo (a recusa da coluna derivada vem primeiro). ROLLBACK já rodou, nada escrito.
      if (error instanceof CompatibleReadOnlyError) {
        sendCompatibleReadOnly(res, error.reason);
        return;
      }
      // Fase 4 (DX-4.6): as duas classes de motivo viram 422 — checadas ANTES do
      // catch genérico. A transação já fez ROLLBACK (withActorContext) quando o
      // erro saiu do bloco acima; nada foi escrito.
      if (error instanceof MoveReasonRequiredError) {
        res.status(422).json({
          success: false,
          error: 'move_reason_required',
          code: 'MOVE_REASON_REQUIRED',
          reason: error.kind,
        });
        return;
      }
      if (error instanceof CompletedNotReachedError) {
        res.status(422).json(COMPLETED_NOT_REACHED_BODY);
        return;
      }
      if (error instanceof MoveReasonInvalidError) {
        res.status(422).json({
          success: false,
          error: 'move_reason_invalid',
          code: 'MOVE_REASON_INVALID',
          reason: error.kind,
        });
        return;
      }
      const message = error instanceof Error ? error.message : 'Unknown error';
      const status = message.includes('not found') ? 404 : 500;
      res.status(status).json({ success: false, error: message });
    }
  }

  /**
   * POST /api/admin/vacancies/blocked-applications/:blockedId/reject
   *
   * "Rechazar" um card da coluna BLOQUEADO (soft-dismiss). NÃO cria candidatura: o
   * trigger 183 proíbe WJA de worker não-REGISTERED (e todo bloqueado é não-REGISTERED).
   * Marca a tentativa como rechazada, com motivo — o card sai de BLOQUEADO e aparece em
   * RECHAZADOS como card de bloqueado (não-arrastável). Reversível via undismiss.
   * Escopo estrito à vaga.
   */
  async rejectBlockedApplication(req: Request, res: Response): Promise<void> {
    try {
      const { blockedId } = req.params;
      if (!blockedId || !z.string().uuid().safeParse(blockedId).success) {
        res.status(400).json({ success: false, error: 'blockedId must be a valid UUID' });
        return;
      }

      const { rejectionReasonCategory } = req.body ?? {};
      if (!rejectionReasonCategory || !REJECTION_REASON_CATEGORIES.includes(rejectionReasonCategory)) {
        res.status(400).json({
          success: false,
          error: `rejectionReasonCategory must be one of: ${REJECTION_REASON_CATEGORIES.join(', ')}`,
        });
        return;
      }

      if (await this.blockedVacancyIsDeBaja(blockedId)) {
        sendVacancyDeBajaReadOnly(res);
        return;
      }

      const ok = await this.blockedWriteRepo.dismiss(blockedId, rejectionReasonCategory);
      if (!ok) {
        res.status(404).json({ success: false, error: 'Blocked application not found' });
        return;
      }

      res.json({ success: true, data: { blockedId, dismissedReason: rejectionReasonCategory } });
    } catch (error) {
      reportError(error instanceof Error ? error : new Error(String(error)), {
        source: 'WJAFunnelController.rejectBlockedApplication',
      });
      const message = error instanceof Error ? error.message : 'Unknown error';
      res.status(500).json({ success: false, error: message });
    }
  }

  /**
   * POST /api/admin/vacancies/blocked-applications/:blockedId/restore
   *
   * "Voltar a bloqueados" — desfaz o rechazo. O card volta de RECHAZADOS para BLOQUEADO
   * (único destino válido para um worker incompleto).
   */
  async undismissBlockedApplication(req: Request, res: Response): Promise<void> {
    try {
      const { blockedId } = req.params;
      if (!blockedId || !z.string().uuid().safeParse(blockedId).success) {
        res.status(400).json({ success: false, error: 'blockedId must be a valid UUID' });
        return;
      }

      if (await this.blockedVacancyIsDeBaja(blockedId)) {
        sendVacancyDeBajaReadOnly(res);
        return;
      }

      const ok = await this.blockedWriteRepo.undismiss(blockedId);
      if (!ok) {
        res.status(404).json({ success: false, error: 'Blocked application not found' });
        return;
      }

      res.json({ success: true, data: { blockedId } });
    } catch (error) {
      reportError(error instanceof Error ? error : new Error(String(error)), {
        source: 'WJAFunnelController.undismissBlockedApplication',
      });
      const message = error instanceof Error ? error.message : 'Unknown error';
      res.status(500).json({ success: false, error: message });
    }
  }

  /** Spec 084 (P4): o card bloqueado pertence a uma vaga dada de baja? (só consulta). */
  private async blockedVacancyIsDeBaja(blockedId: string): Promise<boolean> {
    const res = await this.db.query<{ status: string | null }>(
      `SELECT jp.status FROM worker_blocked_applications b JOIN job_postings jp ON jp.id = b.job_posting_id
        WHERE b.id = $1 AND jp.deleted_at IS NULL`,
      [blockedId],
    );
    return res?.rows?.[0]?.status === 'DE_BAJA';
  }
}
