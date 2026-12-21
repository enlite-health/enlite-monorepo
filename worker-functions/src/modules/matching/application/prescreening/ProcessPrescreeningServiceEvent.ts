import type { Pool, PoolClient } from 'pg';
import { withActorContext, stampActorOnClient } from '@shared/database/actorContext';
import { workerSelfActor, actorSourceFromChangedBy } from '@shared/audit/actorSource';
import { txBoundPool } from '@shared/database/txBoundPool';
import { resolveCanonicalWorkerId } from '@shared/database/resolveCanonicalWorkerId';
import { PubSubClient } from '@shared/events/PubSubClient';
import { enqueueDomainEvent } from '@shared/events/enqueueDomainEvent';
import { APPLICATION_CREATED_EVENT, type ApplicationCreatedPayload } from '@modules/regua/domain/types';
import { logger } from '@shared/logging';
import { TalentumPrescreeningRepository } from '../../infrastructure/TalentumPrescreeningRepository';
import { PrescreeningEventReceiptRepository } from '../../infrastructure/PrescreeningEventReceiptRepository';
import { vacancyStatusOf } from '../../interfaces/controllers/vacancyDeBajaGuard';
import { DE_BAJA_STATUS } from '../../domain/VacancyBajaPolicy';
import {
  matchScoreOf, overwritesScore, toFunnelInput,
  type PrescreeningEventOutcome, type PrescreeningEventResult, type PrescreeningEventType, type PrescreeningEventVerdict,
  type PrescreeningServiceEvent,
} from '../../domain/prescreeningEventContract';
import { resolveEventOrder } from '../../domain/prescreeningEventOrder';
import { detectManualChange, mirrorStatusFor, lastTrailActor } from './prescreeningFunnel';
import { PrescreeningCardSync, cardOutcomeOf, type IPrescreeningConflictNotifier } from './PrescreeningCardSync';
import { applyWithdrawnTransition, PRESCREENING_WITHDRAWN_REASON } from './prescreeningWithdrawal';

/** Porta da régua de comunicação (spec 123 T049): recebe o que a régua precisa (tipo, veredito, ids) e decide o que fazer. */
export type PrescreeningReguaForwarder = (e: {
  type: PrescreeningEventType; verdict: PrescreeningEventVerdict | null; workerId: string; jobPostingId: string;
}) => Promise<void>;

/**
 * Consumidor dos eventos do serviço de pré-screening (spec 114, §9.2). Caminho neutro: só ids, não resolve pessoa por
 * e-mail/telefone, não cria worker e não grava nome nem telefone no enquadre. UMA transação por evento; efeitos
 * externos (Pub/Sub) só depois do COMMIT.
 */
export class ProcessPrescreeningServiceEvent {
  private readonly receipts = new PrescreeningEventReceiptRepository();

  constructor(
    private readonly pool: Pool,
    private readonly prescreeningRepo: TalentumPrescreeningRepository,
    private readonly pubsub: PubSubClient,
    private readonly conflictNotifier: IPrescreeningConflictNotifier,
    private readonly regua?: PrescreeningReguaForwarder,
  ) {}

  async execute(event: PrescreeningServiceEvent): Promise<PrescreeningEventResult> {
    const effects: Array<() => Promise<void>> = [];
    const result = await withActorContext(this.pool, (client) => this.process(client, event, effects));
    for (const effect of effects) await effect(); // já commitado: o consumidor do Pub/Sub enxerga o que a transação gravou
    logger.info({ msg: 'prescreening_event_processed', eventId: event.eventId, sessionId: event.sessionId, type: event.type, outcome: result.outcome });
    return result;
  }

  private async process(
    client: PoolClient, event: PrescreeningServiceEvent, effects: Array<() => Promise<void>>,
  ): Promise<PrescreeningEventResult> {
    await this.receipts.lockSession(client, event.sessionId);
    if (await this.receipts.exists(client, event.eventId)) return { outcome: 'DUPLICATE_EVENT' };

    const tx = txBoundPool(client);
    const record = async (outcome: PrescreeningEventOutcome): Promise<PrescreeningEventResult> =>
      (await this.receipts.insert(client, event, outcome)) ? { outcome } : { outcome: 'DUPLICATE_EVENT' };

    const workerId = await resolveCanonicalWorkerId(tx, event.workerId);
    if (!workerId) return record('SKIPPED_NO_WORKER_OR_JOB');
    const vacancy = await vacancyStatusOf(tx, event.jobPostingId);
    if (vacancy === null) return record('SKIPPED_NO_WORKER_OR_JOB');
    if (vacancy === DE_BAJA_STATUS) return record('SKIPPED_VACANCY_INACTIVE');

    const rawHistory = await this.receipts.history(client, event.sessionId);
    // Desistiu: nada mais da sessão mexe no card, nem veredito atrasado (CA-20). Vale para qualquer tipo, inclusive outro WITHDRAWN.
    if (rawHistory.some((h) => h.type === 'WITHDRAWN')) return record('SKIPPED_WITHDRAWN');
    if (event.type === 'WITHDRAWN') return this.withdraw(client, tx, event, workerId, rawHistory, record);

    const incomingStatus = mirrorStatusFor(event.type, event.verdict);
    const history = rawHistory.map((h) => ({
      status: mirrorStatusFor(h.type, h.verdict), occurredAt: h.occurredAt,
    }));
    const ranks = await this.receipts.ranks(client, [...new Set([...history.map((h) => h.status), incomingStatus])]);
    const rankOf = (status: string) => ranks.get(status) ?? -1;
    // Anterior = o de maior precedência; no empate, o mais recente (o histórico vem em ordem de occurredAt).
    const prior = history.reduce<{ status: string; rank: number; occurredAt: string } | null>((best, h) => {
      const point = { status: h.status, rank: rankOf(h.status), occurredAt: h.occurredAt };
      return !best || point.rank >= best.rank ? point : best;
    }, null);
    const { stale, finalStatus } = resolveEventOrder(prior, { status: incomingStatus, rank: rankOf(incomingStatus), occurredAt: event.occurredAt });
    if (stale) return record('SKIPPED_STALE_EVENT');

    const manual = detectManualChange(toFunnelInput(event), prior?.status ?? null);
    const cardSync = new PrescreeningCardSync(
      this.prescreeningRepo.withPool(tx), tx, this.pubsub, this.conflictNotifier, (effect) => { effects.push(effect); },
      // SUP-36: a candidatura nasce aqui (a tela leva ao chat e não chama track-channel); a régua só abre por `application.created`.
      // O chat faz parte do portal, daí `source: 'portal'` (mesmo valor do ApplyToVacancyUseCase). Mesma transação do recibo.
      async (c, a) => {
        const payload: ApplicationCreatedPayload = { applicationId: a.applicationId, workerId: a.workerId, vacancyId: a.jobPostingId, source: 'portal' };
        await enqueueDomainEvent(c, { event: APPLICATION_CREATED_EVENT, payload });
      },
    );
    const outcome = await cardSync.syncCard(
      { id: event.sessionId, workerId, jobPostingId: event.jobPostingId, externalRef: event.sessionId, status: finalStatus },
      { subtype: event.type, statusLabel: event.verdict ?? undefined, score: matchScoreOf(event.score) },
      manual,
      () => this.ensureEncuadreByIds(tx, workerId, event.jobPostingId),
      overwritesScore(event.type),
    );
    // Régua DENTRO da transação (T049): se ela falhar o recibo é desfeito e o Pub/Sub reentrega; depois do COMMIT a reentrega
    // viraria DUPLICATE_EVENT e a régua perderia o evento. Idempotente na régua, então um COMMIT que falha depois não duplica.
    await this.regua?.({ type: event.type, verdict: event.verdict, workerId, jobPostingId: event.jobPostingId });
    // O card nunca devolve JOB_POSTING_EVENT (é desfecho de vaga, só do webhook antigo).
    return record(outcome as PrescreeningEventOutcome);
  }

  /**
   * `WITHDRAWN` (DF-21): recusa com categoria WORKER_WITHDREW e autor prestador. O autor `worker_self:` NÃO é automático
   * (`isAutomaticActor`): é ele que impede um veredito positivo de desfazer a recusa. Só vale sobre sessão aberta (RF-34).
   * A guarda de staff lê a trilha ANTES do upsert: depois dele a última linha seria a nossa. Desistir não é decisão sobre a nota:
   * `overwriteScore: false` preserva a que já existe (escala-nota.md §3).
   */
  private async withdraw(
    client: PoolClient, tx: Pick<Pool, 'query'>, event: PrescreeningServiceEvent, workerId: string,
    history: Array<{ type: string; verdict: string | null }>,
    record: (outcome: PrescreeningEventOutcome) => Promise<PrescreeningEventResult>,
  ): Promise<PrescreeningEventResult> {
    const statuses = [...new Set(history.map((h) => mirrorStatusFor(h.type, h.verdict)))];
    const ranks = await this.receipts.ranks(client, statuses);
    if (statuses.some((s) => (ranks.get(s) ?? -1) >= 2)) return record('SKIPPED_STALE_EVENT'); // COMPLETED ou acima: concluído não desiste

    const last = await lastTrailActor(client, workerId, event.jobPostingId);
    if (last.exists && actorSourceFromChangedBy(last.changedBy) === 'admin_panel') return record('SKIPPED_HUMAN_LAST');

    await stampActorOnClient(client, workerSelfActor(workerId));
    await client.query(`SELECT set_config('app.move_reason', $1, true)`, [PRESCREENING_WITHDRAWN_REASON]);
    await this.ensureEncuadreByIds(tx, workerId, event.jobPostingId);
    const { previousStage, currentStage } = await this.prescreeningRepo.upsertWorkerJobApplicationFromTalentum(
      { workerId, jobPostingId: event.jobPostingId, applicationFunnelStage: 'REJECTED', matchScore: null, overwriteScore: false }, client,
    );
    await applyWithdrawnTransition(client, workerId, event.jobPostingId, previousStage, event.sessionId);
    // Desistiu: os lembretes do questionário (R03) param. Na transação, como os demais tipos (T049).
    await this.regua?.({ type: 'WITHDRAWN', verdict: null, workerId, jobPostingId: event.jobPostingId });
    return record(cardOutcomeOf(previousStage, currentStage, 'REJECTED') as PrescreeningEventOutcome);
  }

  /** Enquadre só por ids: nenhuma cópia de nome ou telefone. Falha sobe (a transação desfaz e o Pub/Sub reentrega). */
  private async ensureEncuadreByIds(tx: Pick<Pool, 'query'>, workerId: string, jobPostingId: string): Promise<void> {
    await tx.query(
      `INSERT INTO encuadres (worker_id, job_posting_id, import_source_audit, dedup_hash)
       VALUES ($1::uuid, $2::uuid, 'prescreening', md5('prescreening|' || $1::text || '|' || $2::text))
       ON CONFLICT (worker_id, job_posting_id) DO UPDATE SET updated_at = NOW()`,
      [workerId, jobPostingId],
    );
  }
}
