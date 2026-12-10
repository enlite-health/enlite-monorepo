import type { Pool } from 'pg';
import { assertWorkerCanApply, WorkerNotEligibleError } from '../domain/WorkerApplicationEligibility';
import { readVacancyApplicability, type VacancyApplicability } from '../infrastructure/vacancyApplicabilityReader';
import { readWorkerMissingFields } from '../../worker/infrastructure/WorkerCompletenessRepository';

export interface PrescreeningEligibility {
  worker: { id?: string; canApply: boolean; missingFields: string[] };
  vacancy: { accepts: boolean; reason: VacancyApplicability };
}

/** `missingFields` não apurado: "não sei" nunca vira "completo". */
export class EligibilityUnavailableError extends Error {
  readonly code = 'ELIGIBILITY_UNAVAILABLE';
  constructor(message = 'missing fields could not be determined') {
    super(message);
    this.name = 'EligibilityUnavailableError';
  }
}

export interface EligibilityDeps {
  assertWorkerCanApply: typeof assertWorkerCanApply;
  readWorkerMissingFields: typeof readWorkerMissingFields;
  readVacancyApplicability: typeof readVacancyApplicability;
}

/** Consulta só de leitura (114, T024): cadastro e "vaga aceita" são independentes; os predicados vêm dos donos. */
export class ReadPrescreeningEligibilityUseCase {
  constructor(
    private readonly deps: EligibilityDeps = { assertWorkerCanApply, readWorkerMissingFields, readVacancyApplicability },
  ) {}

  async execute(db: Pool, input: { workerId: string; jobPostingId: string }): Promise<PrescreeningEligibility> {
    let canApply = true;
    let missingFields: string[] = [];
    try {
      await this.deps.assertWorkerCanApply(db, input.workerId);
    } catch (err) {
      if (!(err instanceof WorkerNotEligibleError)) throw err;
      canApply = false;
      if (err.reason !== 'worker_disabled') {
        const missing = await this.deps.readWorkerMissingFields(db, input.workerId);
        if (missing === null) throw new EligibilityUnavailableError();
        missingFields = missing;
      }
    }
    const applicability = await this.deps.readVacancyApplicability(db, input.jobPostingId);
    // o serviço exige o id quando canApply (UPSTREAM_UNAVAILABLE sem ele)
    return { worker: { ...(canApply ? { id: input.workerId } : {}), canApply, missingFields }, vacancy: { accepts: applicability === 'APPLICABLE', reason: applicability } };
  }
}
