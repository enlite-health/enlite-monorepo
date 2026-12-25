import type { Pool } from 'pg';
import { withActorContext } from '@shared/database/actorContext';
import { MyOpenPrescreeningRepository } from '../infrastructure/MyOpenPrescreeningRepository';

/** GET /api/workers/me/prescreening/open — a vaga do questionário que a prestadora deixou aberto (spec 120, entrada na raiz). */
export class GetMyOpenPrescreening {
  constructor(private readonly pool: Pool, private readonly repo = new MyOpenPrescreeningRepository()) {}

  async execute(authUid: string): Promise<{ jobPostingId: string | null }> {
    const jobPostingId = await withActorContext(this.pool, (c) => this.repo.findOpenJobPostingId(c, authUid));
    return { jobPostingId };
  }
}
