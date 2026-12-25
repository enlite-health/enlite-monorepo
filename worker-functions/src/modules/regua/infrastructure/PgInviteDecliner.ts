// Adapter do declínio do convite (spec 123 SUP-16): INVITED → REJECTED com WORKER_DECLINED pela trilha do funil
// (`moveApplicationStage`), numa transação, e o evento de etapa publicado só depois do COMMIT (mesmo desenho do Kanban).
import type { Pool } from 'pg';
import { withActorContext } from '@shared/database/actorContext';
import type { PubSubClient } from '@shared/events/PubSubClient';
import { moveApplicationStage } from '../../matching/application/moveApplicationStage';
import { publishStageEvent } from '../../matching/application/publishStageEvent';
import type { DeclineResult, InviteDecliner } from '../application/replyPorts';

export class PgInviteDecliner implements InviteDecliner {
  constructor(private readonly pool: Pool, private readonly pubsub: Pick<PubSubClient, 'publish'>) {}

  async decline(workerId: string, jobPostingId: string): Promise<DeclineResult> {
    let result: DeclineResult = 'NOT_INVITED';
    let eventId: string | null = null;
    await withActorContext(this.pool, async (client) => {
      // Trava a candidatura: dois toques no botão não declinam duas vezes.
      const { rows } = await client.query<{ stage: string | null }>(
        `SELECT application_funnel_stage AS stage FROM worker_job_applications WHERE worker_id = $1 AND job_posting_id = $2 FOR UPDATE`,
        [workerId, jobPostingId],
      );
      if (rows[0]?.stage !== 'INVITED') return;
      // Recusar não é se candidatar: o convite automático chega a quem tem o cadastro incompleto, e o UPSERT do funil
      // (source 'manual') cairia na trava `enforce_worker_registered_for_application`. Vale só nesta transação.
      await client.query(`SET LOCAL app.bypass_registered_guard = 'on'`);
      // Convite sem ficha de enquadre: `encuadreId: null` pula os UPDATE de encuadres (moveApplicationStage.ts:31-36).
      const moved = await moveApplicationStage(client, {
        workerId, jobPostingId, encuadreId: null, targetStage: 'REJECTED', actorUid: null, reasonCategory: 'WORKER_DECLINED',
      });
      if (!moved.moved) throw new Error(`MOVE_REFUSED:${moved.code}`); // falha de regra, não "já declinou": o ROLLBACK desfaz
      eventId = moved.eventId;
      result = 'DECLINED';
    });
    if (eventId) await publishStageEvent(this.pubsub, eventId, 'PgInviteDecliner:decline:publish');
    return result;
  }
}
