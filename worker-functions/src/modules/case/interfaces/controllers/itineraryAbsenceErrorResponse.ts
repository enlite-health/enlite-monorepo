/** Status and code of each itinerary absence refusal: one owner for the itinerary screen and for the shift change requests. `null` = unexpected. */
import {
  AbsenceAlreadyExistsError, AbsenceCancelledError, AbsenceDateInPastError, AbsenceNotFoundError, AbsenceOutsideAllocationError,
  AbsenceWeekdayMismatchError, SubstituteIsTitularError,
} from '../../application/ItineraryAbsenceUseCase';
import { AllocationNotActiveError, AllocationNotFoundError, NotSelectedForServiceError } from '../../application/ItineraryAllocationUseCase';
import { CheckInAlreadyRegisteredError } from '../../application/todayCheckIn';
import { ItineraryOverlapError, overlapMessage } from '../../domain/itineraryOverlap';
import { ServiceExitReasonInvalidError, ServiceExitReasonRequiredError } from '../../domain/serviceExitReason';

const REFUSALS = [
  [AllocationNotFoundError, 404, 'NOT_FOUND'],
  [AbsenceNotFoundError, 404, 'NOT_FOUND'],
  [ServiceExitReasonRequiredError, 422, 'REASON_REQUIRED'],
  [ServiceExitReasonInvalidError, 422, 'REASON_INVALID'],
  [AllocationNotActiveError, 422, 'ALLOCATION_NOT_ACTIVE'],
  [AbsenceCancelledError, 422, 'ABSENCE_CANCELLED'],
  [AbsenceDateInPastError, 422, 'ABSENCE_DATE_IN_PAST'],
  [CheckInAlreadyRegisteredError, 409, 'CHECK_IN_ALREADY_REGISTERED'],
  [AbsenceAlreadyExistsError, 409, 'ABSENCE_ALREADY_EXISTS'],
  [AbsenceWeekdayMismatchError, 422, 'ABSENCE_WEEKDAY_MISMATCH'],
  [AbsenceOutsideAllocationError, 422, 'ABSENCE_OUTSIDE_ALLOCATION'],
  [SubstituteIsTitularError, 422, 'SUBSTITUTE_IS_TITULAR'],
] as const;

export function itineraryAbsenceErrorResponse(err: unknown): { status: number; body: Record<string, unknown> } | null {
  if (err instanceof NotSelectedForServiceError) {
    return { status: 422, body: { success: false, code: 'NOT_SELECTED_FOR_SERVICE', error: 'não está em Selecionado do serviço' } };
  }
  if (err instanceof ItineraryOverlapError) {
    return {
      status: 409,
      body: {
        success: false, code: 'ITINERARY_OVERLAP', error: overlapMessage(err), existing: err.existing, requested: err.requested,
        sameAddress: err.sameAddress, minGapMinutes: err.minGapMinutes,
      },
    };
  }
  const refusal = REFUSALS.find(([type]) => err instanceof type);
  return refusal ? { status: refusal[1], body: { success: false, code: refusal[2] } } : null;
}
