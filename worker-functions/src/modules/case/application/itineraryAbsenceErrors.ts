/** Named errors of `ItineraryAbsenceUseCase`, which re-exports them: import from there. */

/** Ausência inexistente, ou não pertence a este serviço/paciente — o controller mapeia para 404. */
export class AbsenceNotFoundError extends Error {
  constructor(
    readonly patientId: string,
    readonly serviceId: string,
    readonly absenceId: string,
  ) {
    super(`Itinerary absence not found: ${absenceId} (serviceId=${serviceId}, patientId=${patientId})`);
    this.name = 'AbsenceNotFoundError';
  }
}

/** Ausência já cancelada — não aceita substituto novo nem cancelar de novo. */
export class AbsenceCancelledError extends Error {
  constructor(readonly absenceId: string) {
    super(`Itinerary absence is cancelled: ${absenceId}`);
    this.name = 'AbsenceCancelledError';
  }
}

/** D4: "Elegir quién entra" achou o turno já coberto (a corrida perdeu) — 409 `ALREADY_COVERED` no pedido de substituição. */
export class AbsenceAlreadyCoveredError extends Error {
  constructor(readonly absenceId: string) {
    super(`Itinerary absence already has a substitute: ${absenceId}`);
    this.name = 'AbsenceAlreadyCoveredError';
  }
}

/** A ausência nasce para hoje ou depois — a passada é SEMENTE por SQL (DX-13.15, critério 10). */
export class AbsenceDateInPastError extends Error {
  constructor(
    readonly allocationId: string,
    readonly date: string,
  ) {
    super(`Absence date is in the past: ${date} (allocationId=${allocationId})`);
    this.name = 'AbsenceDateInPastError';
  }
}

/** Corrida no índice `uq_piab_open` (23505): já há uma ausência aberta nesta alocação/data. */
export class AbsenceAlreadyExistsError extends Error {
  constructor(
    readonly allocationId: string,
    readonly date: string,
  ) {
    super(`An open absence already exists for this allocation/date: ${date} (allocationId=${allocationId})`);
    this.name = 'AbsenceAlreadyExistsError';
  }
}

/** `piab_dia_da_semana` (23514): a data não cai no dia da semana do slot da alocação. */
export class AbsenceWeekdayMismatchError extends Error {
  constructor(
    readonly allocationId: string,
    readonly date: string,
  ) {
    super(`Absence date does not match the allocation's slot weekday: ${date} (allocationId=${allocationId})`);
    this.name = 'AbsenceWeekdayMismatchError';
  }
}

/** `piab_fora_da_vigencia` (23514): a data cai fora de `valid_from`/`valid_to` da alocação. */
export class AbsenceOutsideAllocationError extends Error {
  constructor(
    readonly allocationId: string,
    readonly date: string,
  ) {
    super(`Absence date is outside the allocation's validity: ${date} (allocationId=${allocationId})`);
    this.name = 'AbsenceOutsideAllocationError';
  }
}

/** `piab_substituto_e_o_titular` (23514): o substituto é o mesmo prestador titular da alocação. */
export class SubstituteIsTitularError extends Error {
  constructor(
    readonly allocationId: string,
    readonly date: string,
  ) {
    super(`Substitute cannot be the allocation's own titular (allocationId=${allocationId}, date=${date})`);
    this.name = 'SubstituteIsTitularError';
  }
}
