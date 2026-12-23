/**
 * ItineraryAbsenceUseCase — DX-13.7 (caso de uso) + DX-13.6 (o gate): registra a ausência pontual
 * do titular, põe/tira o substituto e cancela. Molde de injeção `ItineraryAllocationUseCase.ts`
 * (Fase 11): `reader` é o MESMO `ServiceTeamReader` (nenhuma 2ª leitura do time), `writer` é o
 * `ItineraryAbsenceWriter` (P16), `allocationWriter` é o `ItineraryAllocationWriter` (Fase 11,
 * REUSADO — porta com `findAllocation`/`findApplicationId`, nunca copiado), `runInTransaction =
 * inPatientTransaction`.
 *
 * O gate do substituto é `canAllocate` da Fase 11 (DX-13.6, IMPORTADO — nenhuma 2ª definição de
 * Selecionado; spec 069: a função mora em `substituteCover.ts`, compartilhada com o pedido de substituição): desde a 041 R1 o gate é o pool do step final da vacante (Selecionados ∪ Equipe de
 * Resposta Rápida da vaga viva, sem rejeitados; inclui quem já substitui — Q-13.3, a 2ª data). O próprio titular da alocação é
 * recusado pelo BANCO (`piab_substituto_e_o_titular`), nunca checado aqui — 1 lugar só para essa
 * regra.
 *
 * `asOf` é sempre `operationDateOf(row.country, now)` (data LOCAL do país, nunca o relógio do
 * processo) — a mesma fonte de `ItineraryAllocationUseCase`/`GetServiceTeamUseCase`. o gate sai de
 * `deriveAllocationPoolFromRows` (041 R1; nunca `deriveServiceTeam` direto — 2ª definição proibida).
 *
 * Motivo (change itinerario-trocas-motivos-e-figma, Fase 2, D3/D4-C4): `register` exige
 * `reasonCategory` — o `code` de um item ATIVO do catálogo `service_exit_reasons`. Ausente →
 * `ServiceExitReasonRequiredError` ANTES do banco; inexistente/inativo → `ServiceExitReasonInvalidError`
 * conferido dentro da transação, ANTES de qualquer escrita (o controller mapeia os dois para 422).
 * Depois grava a ausência e, NO MESMO client e NESTA ordem (ausência → registro), o registro `ABSENCE` em
 * `patient_itinerary_change_log` (`outgoing` = titular da alocação, `incoming` = substituto ou nulo,
 * `effective_date` = a data, `absence_id`). Se o registro falhar, a transação inteira desfaz a ausência.
 *
 * Nenhuma escrita na tabela do paciente, em `contracted_service_rejections`, na alocação antiga do
 * card de atendimento (Fase 14) ou em `worker_job_applications` (só leitura, via
 * `allocationWriter.findApplicationId`, REUSADO). A ausência não move nada fora dela mesma
 * (invariantes 3/9).
 */
import type { PoolClient } from 'pg';
import { inPatientTransaction } from './patientTransaction';
import { operationDateOf } from './itineraryCoverage';
import { ServiceTeamReader, type ServiceTeamRows } from '../infrastructure/ServiceTeamReader';
import { ItineraryAbsenceWriter, type InsertAbsenceInput, type InsertedAbsence, type AbsenceRow } from '../infrastructure/ItineraryAbsenceWriter';
import { ItineraryAllocationWriter, type AllocationRow } from '../infrastructure/ItineraryAllocationWriter';
import { ItineraryChangeLogWriter, type InsertItineraryChangeInput } from '../infrastructure/ItineraryChangeLogWriter';
import { SubstitutionRequestWriter, type InsertSubstitutionRequestInput } from '../infrastructure/SubstitutionRequestWriter';
import { ServiceExitReasonReader, type ServiceExitReasonOption } from '../infrastructure/ServiceExitReasonReader';
import { ServiceExitReasonRequiredError, ServiceExitReasonInvalidError } from '../domain/serviceExitReason';
import { resolveSubstituteApplicationId } from './substituteCover';
import { assertNoCheckIn, couldBeToday, type TodayShift } from './todayCheckIn';
import type { PresenceReader } from './ports/PresenceReaderPort';
import { HttpPresenceReader } from '../infrastructure/HttpPresenceReader';
import { fromPgError, type PgOverlapLikeError } from '../domain/itineraryOverlap';
import { AllocationNotFoundError, AllocationNotActiveError } from './ItineraryAllocationUseCase';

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

export interface ItineraryAbsenceReaderPort {
  readWith(client: PoolClient, patientId: string, serviceId: string): Promise<ServiceTeamRows | null>;
}

export interface ItineraryAbsenceWriterPort {
  insertAbsence(client: PoolClient, input: InsertAbsenceInput): Promise<InsertedAbsence>;
  findAbsence(client: PoolClient, patientId: string, serviceId: string, absenceId: string): Promise<AbsenceRow | null>;
  updateSubstitute(
    client: PoolClient,
    id: string,
    substituteWorkerId: string | null,
    substituteApplicationId: string | null,
    actorUid: string,
    onlyIfUncovered?: boolean,
  ): Promise<number>;
  cancelAbsence(client: PoolClient, id: string, actorUid: string): Promise<number>;
}

export interface ItineraryAbsenceAllocationPort {
  findAllocation(client: PoolClient, patientId: string, serviceId: string, allocationId: string): Promise<AllocationRow | null>;
  findApplicationId(client: PoolClient, workerId: string, vacancyId: string): Promise<string | null>;
}

/** Catálogo de motivos de saída (migration 492) — só o que o `register` precisa. */
export interface ItineraryAbsenceReasonCatalogPort {
  findActiveByCode(client: PoolClient, code: string): Promise<ServiceExitReasonOption | null>;
}

/** Registro de trocas (migration 494) — só o `insert`. */
export interface ItineraryAbsenceChangeLogPort {
  insert(client: PoolClient, input: InsertItineraryChangeInput): Promise<{ id: string }>;
}

/** Cabeçalho do pedido (migration 548) — só o `insert`. */
export interface ItineraryAbsenceRequestPort {
  insert(client: PoolClient, input: InsertSubstitutionRequestInput): Promise<{ id: string }>;
}

type TransactionRunner = <T>(fn: (client: PoolClient) => Promise<T>) => Promise<T>;

export interface ItineraryAbsenceRegisterInput {
  patientId: string;
  serviceId: string;
  allocationId: string;
  date: string;
  substituteWorkerId?: string | null;
  /** `code` de um item ATIVO do catálogo de motivos de saída; `unknown` porque a borda deixa a ausência chegar ao caso de uso (422, não 400). */
  reasonCategory?: unknown;
  actorUid: string;
  now?: Date;
}

export interface ItineraryAbsenceSetSubstituteInput {
  patientId: string;
  serviceId: string;
  absenceId: string;
  substituteWorkerId: string | null;
  actorUid: string;
  now?: Date;
  /** D4: só grava se o turno ainda está SEM substituto (`substitute_worker_id IS NULL` no WHERE); senão `AbsenceAlreadyCoveredError`. */
  onlyIfUncovered?: boolean;
}

export interface ItineraryAbsenceCancelInput {
  patientId: string;
  serviceId: string;
  absenceId: string;
  actorUid: string;
}

export interface ItineraryAbsenceResult {
  absenceId: string;
  allocationId: string;
  date: string;
  substituteWorkerId: string | null;
  status: 'OPEN' | 'CANCELLED';
  /** Só no `register` de hoje com o attendance fora: a ausência foi gravada sem conferir a entrada. */
  presenceUnverified?: true;
}

/**
 * Decodifica o erro do banco na classe certa (função pura, sem estado) — `fromPgError` primeiro (o
 * 23P01 da trava de sobreposição, DX-13.2, reusado sem mudança), depois os 23505/23514 específicos
 * da ausência. Qualquer outro código/constraint/mensagem → `null` (quem chama relança o original).
 */
export function absenceErrorFromPg(err: unknown, allocationId: string, date: string): Error | null {
  const overlap = fromPgError(err as PgOverlapLikeError);
  if (overlap !== null) return overlap;

  const e = err as { code?: string; constraint?: string; message?: string };
  if (e.code === '23505' && e.constraint === 'uq_piab_open') return new AbsenceAlreadyExistsError(allocationId, date);
  if (e.code === '23514' && e.message === 'piab_dia_da_semana') return new AbsenceWeekdayMismatchError(allocationId, date);
  if (e.code === '23514' && e.message === 'piab_fora_da_vigencia') return new AbsenceOutsideAllocationError(allocationId, date);
  if (e.code === '23514' && e.message === 'piab_substituto_e_o_titular') return new SubstituteIsTitularError(allocationId, date);
  return null;
}

export class ItineraryAbsenceUseCase {
  constructor(
    private readonly reader: ItineraryAbsenceReaderPort = new ServiceTeamReader(),
    private readonly writer: ItineraryAbsenceWriterPort = new ItineraryAbsenceWriter(),
    private readonly allocationWriter: ItineraryAbsenceAllocationPort = new ItineraryAllocationWriter(),
    private readonly runInTransaction: TransactionRunner = inPatientTransaction,
    private readonly reasonCatalog: ItineraryAbsenceReasonCatalogPort = new ServiceExitReasonReader(),
    private readonly changeLog: ItineraryAbsenceChangeLogPort = new ItineraryChangeLogWriter(),
    private readonly requests: ItineraryAbsenceRequestPort = new SubstitutionRequestWriter(),
    private readonly presence: PresenceReader = new HttpPresenceReader(),
  ) {}

  /** O turno a conferir no attendance: só quando `date` é hoje no país. Transação própria, curta, para a chamada HTTP ficar fora. */
  private todayShift(input: ItineraryAbsenceRegisterInput, now: Date): Promise<TodayShift[]> {
    const { patientId, serviceId, allocationId, date } = input;
    if (!couldBeToday(date, now)) return Promise.resolve([]);
    return this.runInTransaction(async (client) => {
      const allocation = await this.allocationWriter.findAllocation(client, patientId, serviceId, allocationId);
      if (allocation?.status !== 'ACTIVE' || !allocation.slotId || !allocation.workerId) return [];
      const row = await this.reader.readWith(client, patientId, serviceId);
      return row !== null && operationDateOf(row.country, now) === date ? [{ slotId: allocation.slotId, date, workerId: allocation.workerId }] : [];
    });
  }

  /** Só o gate + `findApplicationId` quando HÁ substituto — sem substituto, os 2 campos gravam `null`. O gate é `substituteCover.ts` (fonte única). */
  private substituteApplicationFor(
    client: PoolClient,
    patientId: string,
    serviceId: string,
    row: ServiceTeamRows,
    substituteWorkerId: string,
    now: Date,
  ): Promise<string> {
    return resolveSubstituteApplicationId(this.allocationWriter, client, { patientId, serviceId, team: row, now }, substituteWorkerId);
  }

  async register(input: ItineraryAbsenceRegisterInput): Promise<ItineraryAbsenceResult> {
    const { patientId, serviceId, allocationId, date, substituteWorkerId = null, reasonCategory, actorUid, now = new Date() } = input;
    if (reasonCategory === undefined || reasonCategory === null || reasonCategory === '') throw new ServiceExitReasonRequiredError();
    if (typeof reasonCategory !== 'string') throw new ServiceExitReasonInvalidError();
    const presence = await assertNoCheckIn(this.presence, await this.todayShift(input, now));
    return this.runInTransaction(async (client) => {
      const allocation = await this.allocationWriter.findAllocation(client, patientId, serviceId, allocationId);
      if (allocation === null) throw new AllocationNotFoundError(patientId, serviceId, allocationId);
      if (allocation.status !== 'ACTIVE') throw new AllocationNotActiveError(allocationId);

      const row = await this.reader.readWith(client, patientId, serviceId);
      if (row === null) throw new AllocationNotFoundError(patientId, serviceId, allocationId);

      const asOf = operationDateOf(row.country, now);
      if (date < asOf) throw new AbsenceDateInPastError(allocationId, date);

      const substituteApplicationId =
        substituteWorkerId === null ? null : await this.substituteApplicationFor(client, patientId, serviceId, row, substituteWorkerId, now);

      // Motivo do catálogo (ativo), conferido ANTES de qualquer escrita.
      if ((await this.reasonCatalog.findActiveByCode(client, reasonCategory)) === null) throw new ServiceExitReasonInvalidError();
      if (!allocation.workerId) throw new Error(`allocation without titular worker: ${allocationId}`);

      // 548 (P3): toda ausência nasce com pedido; a rota avulsa cria o pedido de 1 turno (mesmo escritor do create do 069).
      const request = await this.requests.insert(client, { serviceId, outgoingWorkerId: allocation.workerId, reasonCode: reasonCategory, actorUid });
      let inserted: InsertedAbsence;
      try {
        inserted = await this.writer.insertAbsence(client, {
          allocationId,
          requestId: request.id,
          date,
          substituteWorkerId,
          substituteApplicationId,
          actorUid,
        });
      } catch (err) {
        const mapped = absenceErrorFromPg(err, allocationId, date);
        throw mapped ?? err;
      }
      // Registro da troca: MESMO client, DEPOIS da ausência, fora do try/catch de decodificação (um erro
      // aqui não é erro de ausência; sobe cru e a transação desfaz a ausência junto).
      await this.changeLog.insert(client, {
        serviceId,
        kind: 'ABSENCE',
        outgoingWorkerId: allocation.workerId,
        incomingWorkerId: substituteWorkerId,
        assignmentId: allocationId,
        absenceId: inserted.id,
        requestId: request.id,
        effectiveDate: inserted.date,
        reasonCode: reasonCategory,
        actorUid,
      });
      return { absenceId: inserted.id, allocationId, date: inserted.date, substituteWorkerId, status: 'OPEN' as const, ...(presence.unverified && { presenceUnverified: true as const }) };
    });
  }

  /** `substituteWorkerId: null` tira o substituto (o dia volta a ser alerta) — sem gate, sem candidatura. */
  async setSubstitute(input: ItineraryAbsenceSetSubstituteInput): Promise<ItineraryAbsenceResult> {
    return this.runInTransaction((client) => this.setSubstituteWith(client, input));
  }

  /**
   * Corpo de `setSubstitute` no client recebido (spec 069, T209): quem compõe ("Elegir quién entra" do pedido) põe o substituto
   * em N ausências na MESMA transação, sem abrir outra.
   */
  async setSubstituteWith(client: PoolClient, input: ItineraryAbsenceSetSubstituteInput): Promise<ItineraryAbsenceResult> {
    const { patientId, serviceId, absenceId, substituteWorkerId, actorUid, now = new Date(), onlyIfUncovered = false } = input;
    const absence = await this.writer.findAbsence(client, patientId, serviceId, absenceId);
    if (absence === null) throw new AbsenceNotFoundError(patientId, serviceId, absenceId);
    if (absence.cancelled) throw new AbsenceCancelledError(absenceId);

    const row = await this.reader.readWith(client, patientId, serviceId);
    if (row === null) throw new AbsenceNotFoundError(patientId, serviceId, absenceId);

    const asOf = operationDateOf(row.country, now);
    if (absence.date < asOf) throw new AbsenceDateInPastError(absence.allocationId, absence.date);

    const substituteApplicationId =
      substituteWorkerId === null ? null : await this.substituteApplicationFor(client, patientId, serviceId, row, substituteWorkerId, now);

    try {
      const rowCount = await this.writer.updateSubstitute(client, absenceId, substituteWorkerId, substituteApplicationId, actorUid, onlyIfUncovered);
      if (rowCount === 0) {
        if (!onlyIfUncovered) throw new AbsenceCancelledError(absenceId);
        // 0 linhas com a guarda tem DUAS causas (cancelou OU outro cobriu entre a leitura e o UPDATE): reler no MESMO client
        // para dizer a verdadeira — "cancelada" não pode virar "já coberta".
        const current = await this.writer.findAbsence(client, patientId, serviceId, absenceId);
        if (current === null) throw new AbsenceNotFoundError(patientId, serviceId, absenceId);
        throw current.cancelled ? new AbsenceCancelledError(absenceId) : new AbsenceAlreadyCoveredError(absenceId);
      }
    } catch (err) {
      if (err instanceof AbsenceCancelledError || err instanceof AbsenceAlreadyCoveredError || err instanceof AbsenceNotFoundError) throw err;
      const mapped = absenceErrorFromPg(err, absence.allocationId, absence.date);
      throw mapped ?? err;
    }

    return { absenceId, allocationId: absence.allocationId, date: absence.date, substituteWorkerId, status: 'OPEN' as const };
  }

  async cancel(input: ItineraryAbsenceCancelInput): Promise<ItineraryAbsenceResult> {
    const { patientId, serviceId, absenceId, actorUid } = input;
    return this.runInTransaction(async (client) => {
      const absence = await this.writer.findAbsence(client, patientId, serviceId, absenceId);
      if (absence === null) throw new AbsenceNotFoundError(patientId, serviceId, absenceId);
      if (absence.cancelled) throw new AbsenceCancelledError(absenceId);

      // Achado C4 (veredito parcial-1): `rowCount` do UPDATE era ignorado — uma corrida de 2
      // cancelamentos concorrentes devolvia 200 CANCELLED nos dois. `cancelAbsence` tem
      // `cancelled_at IS NULL` no WHERE (`ItineraryAbsenceWriter.ts:13-14`): `rowCount === 0` é a
      // MESMA corrida que `setSubstitute` já trata (linha 258-259) — reusa o MESMO
      // `AbsenceCancelledError`, nunca uma 2ª classe de erro para o mesmo caso.
      // Gate parcial #1: erro de validação do banco vira erro de domínio (nunca 500) — o mesmo
      // decodificador de `register`/`setSubstitute`; `piab_cancelada` é a mesma corrida do
      // `rowCount === 0` (já cancelada → o MESMO `AbsenceCancelledError`).
      try {
        const rowCount = await this.writer.cancelAbsence(client, absenceId, actorUid);
        if (rowCount === 0) throw new AbsenceCancelledError(absenceId);
      } catch (err) {
        if (err instanceof AbsenceCancelledError) throw err;
        const e = err as { code?: string; message?: string };
        if (e.code === '23514' && e.message === 'piab_cancelada') throw new AbsenceCancelledError(absenceId);
        const mapped = absenceErrorFromPg(err, absence.allocationId, absence.date);
        throw mapped ?? err;
      }

      return { absenceId, allocationId: absence.allocationId, date: absence.date, substituteWorkerId: absence.substituteWorkerId, status: 'CANCELLED' as const };
    });
  }
}
