import { Pool, PoolClient } from 'pg';
import { TalentumPrescreeningRepository } from '../../infrastructure/TalentumPrescreeningRepository';
import { PubSubClient } from '@shared/events/PubSubClient';
import { logger } from '@shared/logging';
import { stampActorOnClient } from '@shared/database/actorContext';
import {
  deriveFunnelStage, toPersistedFunnelStage, applyNotQualifiedTransition, applyExpiredTransition,
  revertAutoRejectionOnPositiveVerdict, evaluateFunnelGuard, PRESCREENING_MANUAL_ACTOR_ID, PRESCREENING_EXPIRED_REASON,
} from './prescreeningFunnel';
import type { TalentumCardOutcome } from '../../domain/TalentumCardOutcome';

const TAG = '[ProcessTalentumPrescreening]';

/** Aviso `CONFLITO_HUMANO` (spec 095 §3.4/§13.6). Só ids, sem PII. */
export interface IPrescreeningConflictNotifier {
  notify(client: PoolClient, conflict: { workerId: string; jobPostingId: string; talentumPrescreeningId: string }): Promise<void>;
}

/** Alvo do card: `id` e `externalRef` só entram em log e na trilha; `status` é o espelho FINAL já decidido. */
export interface CardSyncTarget {
  id: string;
  workerId: string | null;
  jobPostingId: string | null;
  externalRef: string;
  status?: string | null;
}

export interface CardSyncInput {
  subtype: string;
  statusLabel?: string;
  score?: number | null;
}

/**
 * Resultado no card pela etapa ANTERIOR × FINAL (depois do upsert e da reversão) × PEDIDA. A reversão de rejeição
 * automática, que tira o card de REJECTED, cai no 1º caso (final ≠ anterior) sem tratamento próprio.
 */
export function cardOutcomeOf(previousStage: string | null, finalStage: string, requestedStage: string): TalentumCardOutcome {
  if (finalStage !== previousStage) return 'CARD_MOVED';
  return finalStage === requestedStage ? 'CARD_SAME_STAGE' : 'CARD_KEPT_HIGHER_STAGE';
}

/** Chamado DENTRO da transação do card quando o upsert CRIOU a candidatura (spec 123 SUP-36). Só o caminho do serviço novo o passa. */
export type OnApplicationCreated = (client: PoolClient, created: { applicationId: string; workerId: string; jobPostingId: string }) => Promise<void>;

/** O que mexe no card do Kanban (WJA + encuadre + eventos) a partir de um evento de pré-screening; comum aos dois caminhos. */
export class PrescreeningCardSync {
  constructor(
    private readonly prescreeningRepo: TalentumPrescreeningRepository,
    private readonly pool: Pool,
    private readonly pubsub: PubSubClient,
    private readonly conflictNotifier: IPrescreeningConflictNotifier,
    private readonly deferEffect?: (effect: () => Promise<void>) => void,
    private readonly onApplicationCreated?: OnApplicationCreated,
  ) {}

  async syncCard(
    target: CardSyncTarget,
    input: CardSyncInput,
    manual: boolean,
    ensureEncuadre: () => Promise<void>,
    // false = o `null` do evento é "não se aplica": a nota que já está na linha fica (spec 120, escala-nota.md §3). O webhook legado grava sempre.
    overwriteScore = true,
  ): Promise<TalentumCardOutcome> {
    if (!target.workerId || !target.jobPostingId) {
      // O alarme (linha em talentum_webhook_divergences + reportError) já saiu em persistPrescreening.
      console.log(
        `${TAG} syncFunnel SKIPPED — sem worker/vaga: workerId=${target.workerId}, ` +
        `jobPostingId=${target.jobPostingId}, prescreeningId=${target.id}`,
      );
      return 'SKIPPED_NO_WORKER_OR_JOB';
    }

    const funnelStage = deriveFunnelStage(input.subtype, input.statusLabel);

    // Rótulo fora do mapeamento (STATUS_CHANGED, ou ANALYZED com label que não é veredito/EXPIRED; ex.: COMPLETED_NO_ANALYSIS,
    // "Entrevista"): o card não muda. ANALYZED sem label ou PENDING seguem o fluxo de sempre. Só ids e enums no log.
    if (funnelStage === 'ANALYZED' && (input.subtype === 'STATUS_CHANGED' || (input.subtype === 'ANALYZED' && input.statusLabel && input.statusLabel !== 'PENDING'))) {
      logger.warn({
        subtype: input.subtype, statusLabel: input.statusLabel,
        talentumPrescreeningId: target.externalRef, prescreeningId: target.id,
      }, 'talentum_label_sem_mapeamento');
      return 'SKIPPED_UNMAPPED_LABEL';
    }

    // EXPIRED atrasado depois de um veredito (spec 095 §3.1/§3.4, T-095-11): a trava de ordem segurou o espelho no veredito
    // (`target.status` é o FINAL gravado), então a candidatura também não é rejeitada por expiração.
    if (funnelStage === 'EXPIRED' && target.status != null && target.status !== 'EXPIRED') {
      console.log(`${TAG} syncFunnel SKIPPED — EXPIRED atrasado, o espelho manteve ${target.status}: WJA/encuadre intactos | prescreeningId=${target.id}`);
      return 'SKIPPED_LATE_EXPIRED';
    }

    // A última movimentação da candidatura decide se WJA/encuadre podem mudar (decisão 6; "manual não é revertido";
    // expiração não desfaz movimento humano nosso).
    const guard = await evaluateFunnelGuard(this.pool, target.workerId, target.jobPostingId, manual, funnelStage);
    if (guard === 'HUMAN_CONFLICT') {
      await this.notifyHumanConflict(target.workerId, target.jobPostingId, target.externalRef);
      console.log(`${TAG} syncFunnel SKIPPED — mudança manual do Talentum × movimento humano nosso: só o espelho muda | prescreeningId=${target.id}`);
      return 'SKIPPED_HUMAN_CONFLICT';
    }
    if (guard === 'AFTER_MANUAL' || guard === 'HUMAN_LAST') {
      console.log(`${TAG} syncFunnel SKIPPED — evento automático depois de movimentação humana (${guard}): só o espelho muda | prescreeningId=${target.id}`);
      return guard === 'AFTER_MANUAL' ? 'SKIPPED_AFTER_MANUAL' : 'SKIPPED_HUMAN_LAST';
    }

    console.log(`${TAG} syncFunnel | subtype=${input.subtype} | statusLabel=${input.statusLabel ?? 'none'} → funnelStage=${funnelStage} | score=${input.score ?? null}`);

    await ensureEncuadre();

    if (funnelStage !== 'ANALYZED') {
      return this.upsertApplicationAndEmitEvent(
        target.workerId, target.jobPostingId, funnelStage, input.score ?? null, target.id, manual, overwriteScore,
      );
    }
    console.log(`${TAG} syncFunnel: skipped WJA upsert (ANALYZED without statusLabel)`);
    return 'SKIPPED_NO_VERDICT';
  }

  private async upsertApplicationAndEmitEvent(
    workerId: string,
    jobPostingId: string,
    funnelStage: string,
    matchScore: number | null,
    prescreeningId?: string,
    manual = false,
    overwriteScore = true,
  ): Promise<TalentumCardOutcome> {
    // F3 (mig 191): NOT_QUALIFIED não existe mais no enum — converter pra REJECTED antes do upsert.
    const effectiveFunnelStage = toPersistedFunnelStage(funnelStage);

    let qualifiedEventId: string | null = null;
    let outcome: TalentumCardOutcome;
    const client = await this.pool.connect();

    try {
      await client.query('BEGIN');
      // Mudança manual: o ator vira `changed_by` na trilha (gatilho lê `app.current_uid`, LOCAL a esta transação).
      if (manual) await stampActorOnClient(client, { source: 'sync_import', id: PRESCREENING_MANUAL_ACTOR_ID });
      // Expiração: o gatilho da trilha (migration 478) lê o `reason_category` de `app.move_reason`, LOCAL a esta transação
      // (mesmo molde de `moveApplicationStage`). A transição NQ não carimba motivo; a expiração sim (TALENTUM_EXPIRED).
      if (funnelStage === 'EXPIRED') await client.query(`SELECT set_config('app.move_reason', $1, true)`, [PRESCREENING_EXPIRED_REASON]);

      const { previousStage, currentStage, applicationId } = await this.prescreeningRepo.upsertWorkerJobApplicationFromTalentum(
        { workerId, jobPostingId, applicationFunnelStage: effectiveFunnelStage, matchScore, overwriteScore },
        client,
      );
      // Convidado (INVITED) que entra na pré-seleção pelo chat acabou de se postular: a postulação nasce agora (abre a R03).
      // Só este caminho automático; arrastar no Kanban não transforma convite em postulação.
      const postulouAgora = previousStage === null || (previousStage === 'INVITED' && currentStage !== 'INVITED');
      if (postulouAgora) await this.onApplicationCreated?.(client, { applicationId, workerId, jobPostingId });
      console.log(`${TAG} WJA: ${previousStage ?? 'NEW'} → ${effectiveFunnelStage} | worker=${workerId} | job=${jobPostingId} | score=${matchScore}`);

      // Veredito positivo sobre um REJECTED que foi do próprio Talentum: o upsert acima manteve REJECTED (etapa não regride).
      // Desfaz ANTES do evento qualified: o previousStage do evento continua o do upsert (REJECTED ≠ QUALIFIED → emite, source talentum).
      const reverted = await revertAutoRejectionOnPositiveVerdict(client, workerId, jobPostingId, effectiveFunnelStage, previousStage, prescreeningId);
      if (reverted) {
        console.log(`${TAG} auto-reject REVERTED → WJA stage=${effectiveFunnelStage} | worker=${workerId} | job=${jobPostingId}`);
      }
      // `qualified` e o resultado saem da etapa FINAL do card, não da pedida: a precedência pode ter mantido uma mais alta (spec 111).
      const finalStage = reverted ? effectiveFunnelStage : currentStage;
      outcome = cardOutcomeOf(previousStage, finalStage, effectiveFunnelStage);
      qualifiedEventId = await this.handleQualifiedTransition(client, workerId, jobPostingId, finalStage, previousStage);
      // Passa o funnelStage ORIGINAL (NOT_QUALIFIED) para handleNotQualifiedTransition identificar a transição,
      // mas o upsert já gravou REJECTED — handleNotQualifiedTransition só cuida do encuadre + domain events agora.
      await this.handleNotQualifiedTransition(client, workerId, jobPostingId, funnelStage, previousStage, prescreeningId);
      if (await applyExpiredTransition(client, workerId, jobPostingId, funnelStage, previousStage, prescreeningId)) {
        console.log(`${TAG} EXPIRED auto-reject complete → WJA stage=REJECTED | worker=${workerId} | job=${jobPostingId}`);
      }

      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }

    await this.publishQualifiedEvent(qualifiedEventId);
    return outcome;
  }

  /** Aviso `CONFLITO_HUMANO` numa transação própria curta: o espelho já foi gravado; WJA/encuadre não mudam. */
  private async notifyHumanConflict(workerId: string, jobPostingId: string, talentumPrescreeningId: string): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await this.conflictNotifier.notify(client, { workerId, jobPostingId, talentumPrescreeningId });
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  private async handleQualifiedTransition(
    client: PoolClient, workerId: string, jobPostingId: string, funnelStage: string, previousStage: string | null,
  ): Promise<string | null> {
    if (funnelStage !== 'QUALIFIED' || previousStage === 'QUALIFIED') return null;

    const result = await client.query(
      `INSERT INTO domain_events (event, payload) VALUES ('funnel_stage.qualified', $1::jsonb) RETURNING id`,
      // `source` só MEDE quem disparou (webhook × arrasto humano no Kanban); lido por StageMessageHandler.
      [JSON.stringify({ workerId, jobPostingId, source: 'talentum' })],
    );
    const eventId = result.rows[0].id;
    console.log(`${TAG} QUALIFIED transition → domain_event id=${eventId}`);
    return eventId;
  }

  private async handleNotQualifiedTransition(
    client: PoolClient, workerId: string, jobPostingId: string, funnelStage: string, previousStage: string | null,
    prescreeningId?: string,
  ): Promise<void> {
    // Implementação única em talentumFunnel.ts (também usada pelo script de reconciliação).
    if (await applyNotQualifiedTransition(client, workerId, jobPostingId, funnelStage, previousStage, prescreeningId)) {
      console.log(`${TAG} NOT_QUALIFIED auto-reject complete → WJA stage=REJECTED | worker=${workerId} | job=${jobPostingId}`);
    }
  }

  private async publishQualifiedEvent(eventId: string | null): Promise<void> {
    if (!eventId) return;
    // Dentro da transação do processador o domain_event ainda não está commitado: publicar agora faria o consumidor
    // do Pub/Sub não achá-lo. O chamador roda o efeito depois do COMMIT (e o descarta se a linha desfizer).
    if (this.deferEffect) {
      this.deferEffect(() => this.publishNow(eventId));
      return;
    }
    await this.publishNow(eventId);
  }

  private async publishNow(eventId: string): Promise<void> {
    try {
      await this.pubsub.publish('talentum-prescreening-qualified', { eventId });
      console.log(`${TAG} Pub/Sub published talentum-prescreening-qualified eventId=${eventId}`);
    } catch (err) {
      console.error(`${TAG} Pub/Sub publish failed (safety net will retry):`, (err as Error)?.message ?? err);
    }
  }
}
