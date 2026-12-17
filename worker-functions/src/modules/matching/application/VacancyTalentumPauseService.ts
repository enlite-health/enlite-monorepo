/**
 * VacancyTalentumPauseService — spec 120 (Talentum desligada): não há mais chamada à Talentum. Ao baixar ou
 * reativar a vaga, só LIMPA o marcador legado `job_postings.talentum_pause_state` (coluna mantida como dado
 * histórico; nada novo é gravado nela). Os chamadores seguem usando a mesma porta `VacancyBajaSideEffects`.
 */
import type { Pool } from 'pg';

export interface TalentumPauseOutcome {
  vacancyId: string;
  state: null;
  attempted: false;
}

/** Porta mínima que o escritor do serviço contratado usa (injetável no unitário). */
export interface VacancyBajaSideEffects {
  pause(vacancyIds: readonly string[]): Promise<TalentumPauseOutcome[]>;
  resume(vacancyIds: readonly string[]): Promise<TalentumPauseOutcome[]>;
}

export class VacancyTalentumPauseService implements VacancyBajaSideEffects {
  constructor(private readonly db: Pick<Pool, 'query'>) {}

  pause(vacancyIds: readonly string[]): Promise<TalentumPauseOutcome[]> {
    return this.clear(vacancyIds);
  }

  resume(vacancyIds: readonly string[]): Promise<TalentumPauseOutcome[]> {
    return this.clear(vacancyIds);
  }

  private async clear(vacancyIds: readonly string[]): Promise<TalentumPauseOutcome[]> {
    if (vacancyIds.length === 0) return [];
    await this.db.query(`UPDATE job_postings SET talentum_pause_state = NULL WHERE id = ANY($1::uuid[])`, [vacancyIds]);
    return vacancyIds.map((vacancyId) => ({ vacancyId, state: null, attempted: false }));
  }
}
