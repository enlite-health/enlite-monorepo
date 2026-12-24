/**
 * Spec 133 C4 — quem já registrou a entrada de um turno de hoje não pode ganhar ausência nele. A presença é do attendance:
 * chamar FORA da transação do banco. Attendance fora do ar não trava (falta urgente precisa ser reposta): aceita, registra e avisa.
 */
import { logger } from '@shared/logging';
import { occurrenceIdOf } from '../infrastructure/WorkerItineraryReader';
import { PresenceUnavailableError, type PresenceReader } from './ports/PresenceReaderPort';

export class CheckInAlreadyRegisteredError extends Error {
  constructor(readonly date: string) {
    super(`Check-in already registered for the shift on ${date}`);
    this.name = 'CheckInAlreadyRegisteredError';
  }
}

export interface TodayShift {
  slotId: string;
  date: string;
  workerId: string;
}

/** Pré-filtro sem banco: longe de `now` a data não é "hoje" em fuso nenhum, e não vale abrir transação para saber o país. */
export const couldBeToday = (date: string, now: Date): boolean => Math.abs(Date.parse(date) - now.getTime()) < 2 * 86_400_000;

/** `unverified: true` = o attendance não respondeu e a presença não foi conferida. Lança se há entrada registrada. */
export async function assertNoCheckIn(presence: PresenceReader, shifts: readonly TodayShift[]): Promise<{ unverified: boolean }> {
  let unverified = false;
  for (const shift of shifts) {
    try {
      // O leitor só devolve NONE, OPEN, CLOSED e CLOSED_DECLARED; os três últimos nascem de um check-in.
      const status = await presence.statusOf(occurrenceIdOf(shift.slotId, shift.date, shift.workerId));
      if (status !== 'NONE') throw new CheckInAlreadyRegisteredError(shift.date);
    } catch (err) {
      if (!(err instanceof PresenceUnavailableError)) throw err;
      unverified = true;
      logger.warn({ msg: 'absence_presence_unverified', reason: err.reason });
    }
  }
  return { unverified };
}
