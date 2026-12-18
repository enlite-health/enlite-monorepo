import type { Pool } from 'pg';
import { withActorContext } from '@shared/database/actorContext';
import { outcomeOfStage } from '../domain/enquadreEvent';
import { EnquadreEventRepository } from '../infrastructure/EnquadreEventRepository';

/**
 * Encerra a participação ATIVA e faltada (`attendance='absent'`) do AT na vaga, com o mesmo carimbo do `closeEvent` do recrutador
 * (`closed` + resultado pelo estágio vigente). A ausência fica gravada; só a participação deixa de estar aberta, para a régua poder
 * reservar o novo horário do S4b (spec 123, R04). Sem participação ativa faltada (o recrutador já encerrou), não faz nada.
 */
export async function closeNoShowParticipation(db: Pool, workerId: string, jobPostingId: string, repo = new EnquadreEventRepository()): Promise<void> {
  await withActorContext(db, async (client) => {
    const missed = (await repo.listParticipants(client, jobPostingId, null))
      .filter((p) => p.worker_id === workerId && p.release_kind === null && p.attendance === 'absent');
    for (const p of missed) await repo.closeParticipant(client, p.id, outcomeOfStage(p.stage));
  });
}
