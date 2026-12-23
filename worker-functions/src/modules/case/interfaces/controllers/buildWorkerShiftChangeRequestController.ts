/** Composition root of the caregiver's shift change requests (spec 133, B2): the only place that ties the Pg adapter to the use cases. */
import { inPatientTransaction } from '../../application/patientTransaction';
import { ListMyShiftChangeRequestsUseCase } from '../../application/shiftChange/ListMyShiftChangeRequestsUseCase';
import { SubmitShiftChangeRequestUseCase } from '../../application/shiftChange/SubmitShiftChangeRequestUseCase';
import { PgShiftChangeRequestRepository } from '../../infrastructure/PgShiftChangeRequestRepository';
import { WorkerShiftChangeRequestMeController } from './WorkerShiftChangeRequestMeController';

export function buildWorkerShiftChangeRequestController(runInTransaction: typeof inPatientTransaction = inPatientTransaction): WorkerShiftChangeRequestMeController {
  const repository = new PgShiftChangeRequestRepository();
  return new WorkerShiftChangeRequestMeController(
    new SubmitShiftChangeRequestUseCase(repository, repository, runInTransaction),
    new ListMyShiftChangeRequestsUseCase(repository, repository, runInTransaction),
  );
}
