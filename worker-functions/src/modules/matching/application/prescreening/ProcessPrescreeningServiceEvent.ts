import type { Pool, PoolClient } from 'pg';
import { withActorContext } from '@shared/database/actorContext';
import { txBoundPool } from '@shared/database/txBoundPool';
import { resolveCanonicalWorkerId } from '@shared/database/resolveCanonicalWorkerId';
import { PubSubClient } from '@shared/events/PubSubClient';
import { logger } from '@shared/logging';
import { TalentumPrescreeningRepository } from '../../infrastructure/TalentumPrescreeningRepository';
import { PrescreeningEventReceiptRepository } from '../../infrastructure/PrescreeningEventReceiptRepository';
import { vacancyStatusOf } from '../../interfaces/controllers/vacancyDeBajaGuard';
import { DE_BAJA_STATUS } from '../../domain/VacancyBajaPolicy';
import {
  matchScoreOf, toFunnelInput,
  type PrescreeningEventOutcome, type PrescreeningEventResult, type PrescreeningServiceEvent,
} from '../../domain/prescreeningEventContract';
import { resolveEventOrder } from '../../domain/prescreeningEventOrder';
import { detectManualChange, mirrorStatusFor } from './prescreeningFunnel';
import { PrescreeningCardSync, type IPrescreeningConflictNotifier } from './PrescreeningCardSync';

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

    // T046 trata a retirada; o 500 não grava recibo e o Pub/Sub reentrega, nada se perde.
    if (event.type === 'WITHDRAWN') throw new Error('WITHDRAWN: tratado na T046');

    const incomingStatus = mirrorStatusFor(event.type, event.verdict);
    const history = (await this.receipts.history(client, event.sessionId)).map((h) => ({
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
    );
    const outcome = await cardSync.syncCard(
      { id: event.sessionId, workerId, jobPostingId: event.jobPostingId, externalRef: event.sessionId, status: finalStatus },
      { subtype: event.type, statusLabel: event.verdict ?? undefined, score: matchScoreOf(event.score) },
      manual,
      () => this.ensureEncuadreByIds(tx, workerId, event.jobPostingId),
    );
    // O card nunca devolve JOB_POSTING_EVENT (é desfecho de vaga, só do webhook antigo).
    return record(outcome as PrescreeningEventOutcome);
  }

  /** Enquadre só por ids: nenhuma cópia de nome ou telefone. Falha sobe (a transação desfaz e o Pub/Sub reentrega). */
  private async ensureEncuadreByIds(tx: Pick<Pool, 'query'>, workerId: string, jobPostingId: string): Promise<void> {
    await tx.query(
      `INSERT INTO encuadres (worker_id, job_posting_id, import_source_audit, dedup_hash)
       VALUES ($1, $2, 'prescreening', md5('prescreening|' || $1::text || '|' || $2::text))
       ON CONFLICT (worker_id, job_posting_id) DO UPDATE SET updated_at = NOW()`,
      [workerId, jobPostingId],
    );
  }
}
