import { PresenceTimeScopeError, type CaseNumberDirectory, type WorkerDayShiftLister, type WorkerShiftOption } from './ports/PresenceTimePorts';
import type { ActorCountries } from './PresenceReviewUseCase';

/**
 * Turnos de um prestador num dia (spec 126 F10), para o ajuste "sin fila" escolher o turno sem digitar uuid. Roda DEPOIS da guarda da célula
 * `presence_time:request` (a rota). O país pedido é conferido contra o escopo do ator; só voltam turnos de pacientes desse país.
 * Devolve ids, horários e o nº do caso (pseudônimo): nenhum nome, endereço nem texto clínico.
 */
export class ListWorkerShiftsUseCase {
  constructor(
    private readonly shifts: WorkerDayShiftLister,
    private readonly cases: CaseNumberDirectory,
    private readonly countriesOf: ActorCountries,
  ) {}

  async execute(input: { actorUid: string; workerId: string; date: string; country: string }): Promise<WorkerShiftOption[]> {
    const countries = await this.countriesOf(input.actorUid);
    if (!countries.includes(input.country)) throw new PresenceTimeScopeError();
    const inCountry = (await this.shifts.listForWorkerDay(input.workerId, input.date)).filter((s) => s.country === input.country);
    if (inCountry.length === 0) return [];
    const cases = await this.cases.caseNumbers([...new Set(inCountry.map((s) => s.patientId))]);
    return inCountry
      .map((s): WorkerShiftOption => ({ occurrenceId: s.occurrenceId, slotId: s.slotId, start: s.startTime, end: s.endTime, caseNumber: cases.get(s.patientId) ?? null }))
      .sort((a, b) => a.start.localeCompare(b.start));
  }
}
