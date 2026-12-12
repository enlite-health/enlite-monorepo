import { Request, Response } from 'express';
import { reportError } from '@shared/logging';
import { AuthMiddleware } from '@modules/identity';
import { emitirTrilhaDeContato } from '@shared/audit/contactAccessFromRequest';
import { GetServiceTeamUseCase, ServiceTeamNotFoundError, type GetAllocationOptionsResult } from '../../application/GetServiceTeamUseCase';
import {
  ItinerarySlotWriteUseCase,
  ItineraryServiceNotFoundError,
  ServiceWithoutAddressError,
  SlotAlreadyExistsError,
  SlotNotFoundError,
  SlotInactiveError,
  SlotHasActiveAllocationError,
} from '../../application/ItinerarySlotWriteUseCase';
import {
  ItineraryAllocationUseCase,
  NotSelectedForServiceError,
  AlreadyAllocatedInSlotError,
  AllocationNotFoundError,
  AllocationNotActiveError,
  ReplacementDateInPastError,
} from '../../application/ItineraryAllocationUseCase';
import {
  AssembleItineraryUseCase,
  ItineraryPatientNotFoundError,
  NoServiceWithVacancyError,
  ServiceWithoutSlotError,
} from '../../application/AssembleItineraryUseCase';
import { RemoveFromItineraryUseCase } from '../../application/RemoveFromItineraryUseCase';
import { AllocationRestoreConflictError } from '../../application/restoreTitular';
import { ReplaceWithReasonUseCase } from '../../application/ReplaceWithReasonUseCase';
import {
  ServiceTeamWorkerAllocatedError,
  ServiceTeamNotSelectedError,
  ServiceTeamAlreadyRejectedError,
} from '../../application/ServiceTeamMarkUseCase';
import { ServiceTeamReasonRequiredError, ServiceTeamReasonInvalidError } from '../../domain/serviceTeamReason';
import { ServiceExitReasonRequiredError, ServiceExitReasonInvalidError, DestinationRequiredError, DestinationNotAvailableForScheduledError, WorkerHasScheduledAttendancesError } from '../../domain/serviceExitReason';
import { ItineraryOverlapError, overlapMessage } from '../../domain/itineraryOverlap';
import { ServiceSlotOverlapError } from '../../infrastructure/ServiceSlotWriter';
import { insuranceErrorBody } from './insuranceErrorResponse';
import {
  itineraryPatientParamsSchema,
  itineraryServiceParamsSchema,
  itinerarySlotParamsSchema,
  itineraryAllocationParamsSchema,
  itinerarySlotBodySchema,
  itineraryAllocationBodySchema,
  itineraryReplaceBodySchema,
  itineraryEndBodySchema,
} from '../validators/itineraryWriteSchemas';

/**
 * AdminItineraryWriteController — os 7 escritores do itinerário (Fase 11, DX-11.9/DX-11.10):
 *
 *   GET   /patients/:id/contracted-services/:sid/allocation-options
 *   POST  /patients/:id/contracted-services/:sid/itinerary/slots
 *   PATCH /patients/:id/contracted-services/:sid/itinerary/slots/:slotId
 *   POST  /patients/:id/contracted-services/:sid/itinerary/slots/:slotId/end
 *   POST  /patients/:id/contracted-services/:sid/itinerary/slots/:slotId/allocations
 *   POST  /patients/:id/contracted-services/:sid/itinerary/allocations/:allocationId/end
 *   POST  /patients/:id/itinerary/assemble
 *
 * Sem lógica de negócio: os 4 casos de uso (`GetServiceTeamUseCase`/`ItinerarySlotWriteUseCase`/
 * `ItineraryAllocationUseCase`/`AssembleItineraryUseCase`) decidem tudo — o controller só valida
 * forma (zod), despacha e mapeia erro de domínio → HTTP (molde `AdminServiceTeamController.ts:32-139`,
 * construtor não abre banco). Ator por `AuthMiddleware.getAuthContext(req)?.principal.id`; ausente
 * = 401 `UNAUTHENTICATED`, sem `?? 'unknown'` (molde `:82-86`) — nas 6 escritas; a leitura
 * (`allocationOptions`) não grava nada e não exige ator, mesmo molde do `GET` do quadro C/itinerário.
 * `reportError` nunca leva `workerId`.
 */
export class AdminItineraryWriteController {
  constructor(
    private readonly teamUseCase: GetServiceTeamUseCase = new GetServiceTeamUseCase(),
    private readonly slotUseCase: ItinerarySlotWriteUseCase = new ItinerarySlotWriteUseCase(),
    private readonly allocationUseCase: ItineraryAllocationUseCase = new ItineraryAllocationUseCase(),
    private readonly assemblyUseCase: AssembleItineraryUseCase = new AssembleItineraryUseCase(),
    private readonly removeUseCase: RemoveFromItineraryUseCase = new RemoveFromItineraryUseCase(),
    private readonly replaceUseCase: ReplaceWithReasonUseCase = new ReplaceWithReasonUseCase(),
  ) {}

  /** GET .../contracted-services/:sid/allocation-options */
  async allocationOptions(req: Request, res: Response): Promise<void> {
    const params = itineraryServiceParamsSchema.safeParse(req.params);
    if (!params.success) {
      res.status(400).json({ success: false, error: 'Invalid params' });
      return;
    }
    const { id: patientId, sid: serviceId } = params.data;
    try {
      const result = await this.teamUseCase.allocationOptions({ patientId, serviceId, cells: req.permissionCells ?? null });
      emitirTrilhaDeContato(req, this.optionsWorkerIds(result));
      res.status(200).json({ success: true, data: { serviceId: result.serviceId, vacancyId: result.vacancyId, options: result.options } });
    } catch (err: unknown) {
      this.handleError(err, res, 'allocationOptions', patientId, serviceId);
    }
  }

  /** POST .../contracted-services/:sid/itinerary/slots */
  async createSlot(req: Request, res: Response): Promise<void> {
    const params = itineraryServiceParamsSchema.safeParse(req.params);
    if (!params.success) {
      res.status(400).json({ success: false, error: 'Invalid params' });
      return;
    }
    const body = itinerarySlotBodySchema.safeParse(req.body);
    if (!body.success) {
      res.status(400).json({ success: false, error: 'Invalid body' });
      return;
    }
    const actorUid = this.requireActor(req, res);
    if (actorUid === null) return;
    const { id: patientId, sid: serviceId } = params.data;
    try {
      const slot = await this.slotUseCase.create({ patientId, serviceId, ...body.data, actorUid });
      res.status(201).json({ success: true, data: slot });
    } catch (err: unknown) {
      this.handleError(err, res, 'createSlot', patientId, serviceId);
    }
  }

  /** PATCH .../contracted-services/:sid/itinerary/slots/:slotId */
  async updateSlot(req: Request, res: Response): Promise<void> {
    const params = itinerarySlotParamsSchema.safeParse(req.params);
    if (!params.success) {
      res.status(400).json({ success: false, error: 'Invalid params' });
      return;
    }
    const body = itinerarySlotBodySchema.safeParse(req.body);
    if (!body.success) {
      res.status(400).json({ success: false, error: 'Invalid body' });
      return;
    }
    const actorUid = this.requireActor(req, res);
    if (actorUid === null) return;
    const { id: patientId, sid: serviceId, slotId } = params.data;
    try {
      const slot = await this.slotUseCase.update({ patientId, serviceId, slotId, ...body.data, actorUid });
      res.status(200).json({ success: true, data: slot });
    } catch (err: unknown) {
      this.handleError(err, res, 'updateSlot', patientId, serviceId);
    }
  }

  /** POST .../contracted-services/:sid/itinerary/slots/:slotId/end */
  async endSlot(req: Request, res: Response): Promise<void> {
    const params = itinerarySlotParamsSchema.safeParse(req.params);
    if (!params.success) {
      res.status(400).json({ success: false, error: 'Invalid params' });
      return;
    }
    const actorUid = this.requireActor(req, res);
    if (actorUid === null) return;
    const { id: patientId, sid: serviceId, slotId } = params.data;
    try {
      await this.slotUseCase.end({ patientId, serviceId, slotId, actorUid });
      res.status(200).json({ success: true, data: { slotId } });
    } catch (err: unknown) {
      this.handleError(err, res, 'endSlot', patientId, serviceId);
    }
  }

  /** POST .../contracted-services/:sid/itinerary/slots/:slotId/allocations */
  async allocate(req: Request, res: Response): Promise<void> {
    const params = itinerarySlotParamsSchema.safeParse(req.params);
    if (!params.success) {
      res.status(400).json({ success: false, error: 'Invalid params' });
      return;
    }
    const body = itineraryAllocationBodySchema.safeParse(req.body);
    if (!body.success) {
      res.status(400).json({ success: false, error: 'Invalid body' });
      return;
    }
    const actorUid = this.requireActor(req, res);
    if (actorUid === null) return;
    const { id: patientId, sid: serviceId, slotId } = params.data;
    try {
      const allocation = await this.allocationUseCase.allocate({
        patientId,
        serviceId,
        slotId,
        workerId: body.data.workerId,
        actorUid,
      });
      res.status(201).json({ success: true, data: allocation });
    } catch (err: unknown) {
      this.handleError(err, res, 'allocate', patientId, serviceId);
    }
  }

  /** POST .../contracted-services/:sid/itinerary/allocations/:allocationId/end */
  async endAllocation(req: Request, res: Response): Promise<void> {
    const params = itineraryAllocationParamsSchema.safeParse(req.params);
    if (!params.success) {
      res.status(400).json({ success: false, error: 'Invalid params' });
      return;
    }
    // Motivo/destino ausentes NÃO são 400: chegam ao caso de uso e saem 422 (REASON_REQUIRED/DESTINATION_REQUIRED).
    const body = itineraryEndBodySchema.safeParse(req.body ?? {});
    if (!body.success) {
      res.status(400).json({ success: false, error: 'Invalid body' });
      return;
    }
    const actorUid = this.requireActor(req, res);
    if (actorUid === null) return;
    const { id: patientId, sid: serviceId, allocationId } = params.data;
    try {
      const result = await this.removeUseCase.execute({
        patientId,
        serviceId,
        allocationId,
        reasonCategory: body.data.reasonCategory,
        destination: body.data.destination,
        cancelScheduled: body.data.cancelScheduled,
        actorUid,
      });
      res.status(200).json({ success: true, data: result });
    } catch (err: unknown) {
      this.handleError(err, res, 'endAllocation', patientId, serviceId);
    }
  }

  /** POST .../itinerary/allocations/:allocationId/replace (D445.5 — reemplazo permanente) */
  async replace(req: Request, res: Response): Promise<void> {
    const params = itineraryAllocationParamsSchema.safeParse(req.params);
    if (!params.success) {
      res.status(400).json({ success: false, error: 'Invalid params' });
      return;
    }
    const body = itineraryReplaceBodySchema.safeParse(req.body);
    if (!body.success) {
      res.status(400).json({ success: false, error: 'Invalid body' });
      return;
    }
    const actorUid = this.requireActor(req, res);
    if (actorUid === null) return;
    const { id: patientId, sid: serviceId, allocationId } = params.data;
    try {
      const result = await this.replaceUseCase.execute({
        patientId,
        serviceId,
        allocationId,
        newWorkerId: body.data.newWorkerId,
        fromDate: body.data.fromDate,
        reasonCategory: body.data.reasonCategory,
        destination: body.data.destination,
        actorUid,
      });
      res.status(200).json({ success: true, data: result });
    } catch (err: unknown) {
      this.handleError(err, res, 'replace', patientId, serviceId);
    }
  }

  /** POST /patients/:id/itinerary/assemble */
  async assemble(req: Request, res: Response): Promise<void> {
    const params = itineraryPatientParamsSchema.safeParse(req.params);
    if (!params.success) {
      res.status(400).json({ success: false, error: 'Invalid params' });
      return;
    }
    const actorUid = this.requireActor(req, res);
    if (actorUid === null) return;
    const { id: patientId } = params.data;
    try {
      const result = await this.assemblyUseCase.execute({ patientId, actorUid });
      res.status(201).json({ success: true, data: result });
    } catch (err: unknown) {
      this.handleError(err, res, 'assemble', patientId);
    }
  }

  /** Só o ator autenticado — 401 `UNAUTHENTICATED` sem `?? 'unknown'` (nunca autor fantasma). */
  private requireActor(req: Request, res: Response): string | null {
    const actorUid = AuthMiddleware.getAuthContext(req)?.principal.id;
    if (!actorUid) {
      res.status(401).json({ success: false, code: 'UNAUTHENTICATED' });
      return null;
    }
    return actorUid;
  }

  /** Só os `workerId` das opções (a lista devolvida por `allocationOptions`) cujo `displayName` saiu NÃO-nulo. */
  private optionsWorkerIds(result: GetAllocationOptionsResult): Array<string | null | undefined> {
    return result.options.filter((member) => member.displayName !== null).map((member) => member.workerId);
  }

  private handleError(err: unknown, res: Response, method: string, patientId: string, serviceId?: string): void {
    // Os 4 "não encontrado" da DX-11.10, mais `SlotNotFoundError` (update/end/allocate de slot
    // inexistente — fonte única em `ItinerarySlotWriteUseCase`, também usada pelo
    // `ItineraryAllocationUseCase`) e `ServiceTeamNotFoundError` (`allocationOptions`, reuso do
    // `GetServiceTeamUseCase` da Fase 10) — mesma família 404, DESVIO documentado no retorno do passo.
    if (
      err instanceof ItineraryServiceNotFoundError ||
      err instanceof SlotNotFoundError ||
      err instanceof AllocationNotFoundError ||
      err instanceof ItineraryPatientNotFoundError ||
      err instanceof ServiceTeamNotFoundError
    ) {
      res.status(404).json({ success: false, code: 'NOT_FOUND' });
      return;
    }
    if (err instanceof ServiceWithoutAddressError) {
      res.status(422).json({ success: false, code: 'SERVICE_WITHOUT_ADDRESS' });
      return;
    }
    if (err instanceof SlotInactiveError) {
      res.status(422).json({ success: false, code: 'SLOT_INACTIVE' });
      return;
    }
    if (err instanceof SlotHasActiveAllocationError) {
      res.status(422).json({ success: false, code: 'SLOT_HAS_ACTIVE_ALLOCATION' });
      return;
    }
    if (err instanceof SlotAlreadyExistsError) {
      res.status(409).json({ success: false, code: 'SLOT_ALREADY_EXISTS' });
      return;
    }
    // Spec 056: a faixa nova sobrepõe outra do mesmo serviço (constraint `pis_sem_sobreposicao`, 23P01) — a transação desfez.
    if (err instanceof ServiceSlotOverlapError) {
      res.status(409).json({ success: false, code: 'SLOT_OVERLAP' });
      return;
    }
    if (err instanceof NotSelectedForServiceError) {
      res.status(422).json({ success: false, code: 'NOT_SELECTED_FOR_SERVICE', error: 'não está em Selecionado do serviço' });
      return;
    }
    if (err instanceof AlreadyAllocatedInSlotError) {
      res.status(422).json({ success: false, code: 'ALREADY_ALLOCATED_IN_SLOT' });
      return;
    }
    if (err instanceof ItineraryOverlapError) {
      res.status(409).json({
        success: false,
        code: 'ITINERARY_OVERLAP',
        error: overlapMessage(err),
        existing: err.existing,
        requested: err.requested,
        sameAddress: err.sameAddress,
        minGapMinutes: err.minGapMinutes,
      });
      return;
    }
    if (err instanceof ServiceExitReasonRequiredError || err instanceof ServiceTeamReasonRequiredError) {
      res.status(422).json({ success: false, code: 'REASON_REQUIRED' });
      return;
    }
    if (err instanceof ServiceExitReasonInvalidError || err instanceof ServiceTeamReasonInvalidError) {
      res.status(422).json({ success: false, code: 'REASON_INVALID' });
      return;
    }
    if (err instanceof DestinationRequiredError) {
      res.status(422).json({ success: false, code: 'DESTINATION_REQUIRED' });
      return;
    }
    if (err instanceof DestinationNotAvailableForScheduledError) {
      res.status(422).json({ success: false, code: 'DESTINATION_NOT_AVAILABLE_FOR_SCHEDULED' });
      return;
    }
    // 058 P5c: o aviso. Só datas no corpo (`details`, que o cliente HTTP do front já expõe) — nenhum id de pessoa.
    if (err instanceof WorkerHasScheduledAttendancesError) {
      res.status(409).json({
        success: false,
        code: 'WORKER_HAS_SCHEDULED_ATTENDANCES',
        error: 'worker has scheduled attendances',
        details: { substitutionDates: err.substitutionDates, futureEntryFrom: err.futureEntryFrom },
      });
      return;
    }
    // `LEAVE_SERVICE` de quem segue vigente em OUTRA faixa do serviço (o painel encerra só a clicada): o `rejectWith` recusa e a transação desfaz.
    if (err instanceof ServiceTeamWorkerAllocatedError) {
      res.status(422).json({ success: false, code: 'SERVICE_TEAM_WORKER_ALLOCATED', error: 'sigue en otras franjas de este servicio; quitalo de esas primero' });
      return;
    }
    if (err instanceof ServiceTeamNotSelectedError) {
      res.status(422).json({ success: false, code: 'SERVICE_TEAM_NOT_SELECTED' });
      return;
    }
    if (err instanceof ServiceTeamAlreadyRejectedError) {
      res.status(409).json({ success: false, code: 'SERVICE_TEAM_ALREADY_REJECTED' });
      return;
    }
    if (err instanceof AllocationNotActiveError) {
      res.status(422).json({ success: false, code: 'ALLOCATION_NOT_ACTIVE' });
      return;
    }
    // Defeito 17 (spec 069 FR-34): o restore do titular bateu em `uq_pia_open_pair` — 409 com código, nunca 500.
    if (err instanceof AllocationRestoreConflictError) {
      res.status(409).json({ success: false, code: 'ALLOCATION_RESTORE_CONFLICT', error: 'el prestador ya tiene una asignación abierta en esta franja' });
      return;
    }
    if (err instanceof ReplacementDateInPastError) {
      res.status(422).json({ success: false, code: 'REPLACEMENT_DATE_IN_PAST' });
      return;
    }
    if (err instanceof NoServiceWithVacancyError) {
      res.status(422).json({ success: false, code: 'NO_SERVICE_WITH_VACANCY' });
      return;
    }
    if (err instanceof ServiceWithoutSlotError) {
      res.status(422).json({ success: false, code: 'SERVICE_WITHOUT_SLOT', services: err.services });
      return;
    }
    // Spec 058 B (§K): erro CONHECIDO de banco (P0001 da Trava A/`UNKNOWN_COUNTRY`, 23514, 23P01, 22000, concorrência esgotada) sai pelo mapa único; o inesperado segue para 500 + alarme.
    const mapped = insuranceErrorBody(err);
    if (mapped) {
      res.status(mapped.status).json(mapped.body);
      return;
    }
    const e = err instanceof Error ? err : new Error(String(err));
    reportError(e, { source: `AdminItineraryWriteController:${method}`, patientId, serviceId });
    res.status(500).json({ success: false, error: 'Failed to process itinerary request' });
  }
}
