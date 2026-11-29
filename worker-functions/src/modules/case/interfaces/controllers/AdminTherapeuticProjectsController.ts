import { Request, Response } from 'express';
import { z } from 'zod';
import { reportError } from '@shared/logging';
import { AuthMiddleware } from '@modules/identity';
import { cellsOfRequest } from '@modules/identity/permissions';
import {
  TherapeuticProjectRepository,
  ServiceNotOfPatientError,
  SourceVersionNotFoundError,
  PatientNotFoundForProjectError,
  VersionNotCurrentError,
  MacroFieldsLockedError,
  ContactInactiveError,
  ContactNotFoundError,
  WaiveContactForbiddenError,
} from '../../infrastructure/TherapeuticProjectRepository';
import { TherapeuticContactReminderRepository } from '../../infrastructure/TherapeuticContactReminderRepository';
import { TherapeuticProjectContactStatusRepository, toContactStatusViews } from '../../infrastructure/TherapeuticProjectContactStatusRepository';
import type { ContactStatusView } from '../../domain/TherapeuticContactStatus';import { TherapeuticProjectContactsRepository } from '../../infrastructure/TherapeuticProjectContactsRepository';
import {
  TherapeuticCatalogRepository,
  CatalogItemsUnknownError,
  CatalogLabelTakenError,
  CatalogItemNeedsOwnerError,
  ActivityCategoriesOutsideObjectiveError,
  CatalogObjectiveInvalidError,
  CatalogServiceInvalidError,
} from '../../infrastructure/TherapeuticCatalogRepository';
import type { ResolveTherapeuticCatalogCascade } from '../../application/ResolveTherapeuticCatalogCascade';
import type { IcdCategoryLookupPort } from '../../application/ports/IcdCategoryLookupPort';
import type { TherapeuticCatalogLinkPort } from '../../application/ports/TherapeuticCatalogLinkPort';
import { InvalidIcdCategoryCodeError } from '../../domain/icdCategory';
import {
  CatalogLinkOwnerNotFoundError,
  IcdCategoryAlreadyLinkedError,
  IcdCategoryNotInObjectiveError,
} from '../../domain/TherapeuticCatalogLinkErrors';
import { PatientCoverageEmergencyContactRepository } from '../../infrastructure/PatientCoverageEmergencyContactRepository';
import {
  canReadTherapeuticClinical,
  missingTherapeuticClinicalWriteCell,
  projectTherapeuticVersionForActor,
  missingContactOriginCell,
  missingCoverageDirectProfessionalCell,
  PT_WAIVE_CONTACT_CELL,
} from '../../application/therapeuticProjectAccess';
import { PlanFormatMismatchError, type ContactRef, type ResolvedTherapeuticContact } from '../../domain/TherapeuticProject';
import {
  PlanActivityInvalidError,
  PlanBlockIncompleteError,
  PlanBlockWithoutCatalogError,
  PlanObjectiveInvalidError,
} from '../../domain/TherapeuticDiagnosisPlan';
import {
  createTherapeuticProjectSchema,
  annulTherapeuticProjectSchema,
  createCatalogItemSchemaFor,
  updateCatalogItemSchemaFor,
  parseCatalogListQuery,
  cascadeRequestSchema,
  icdCategorySearchQuerySchema,
  categoryLinkBodySchema,
  categoryLinkParamsSchema,
} from '../validators/therapeuticProjectSchemas';
import type { AdminCatalogKind } from '../../domain/serviceExitReason';
import { catalogItemParamsSchema, invalidBody, actorUidOf } from './catalogControllerHelpers';
import { ServiceExitReasonReader } from '../../infrastructure/ServiceExitReasonReader';
import { DatabaseConnection } from '@shared/database/DatabaseConnection';
import { THERAPEUTIC_FIELD_CLASS } from '../../domain/TherapeuticProject';
import { DiagnosisUnknownError } from '../../application/pathologySegments';
import { OmSignalsInvalidError, OmSignalsItemInvalidError, type OmSignalsView } from '../../domain/TherapeuticOmSignals';
import { OmSignalsEncryptionError } from '../../infrastructure/therapeuticProjectErrors';
import { TerminologyUnavailableError } from '@modules/terminology/domain/UnavailableTerminology';

const patientParamsSchema = z.object({ id: z.string().uuid() });
const versionParamsSchema = z.object({ id: z.string().uuid(), vid: z.string().uuid() });


/**
 * AdminTherapeuticProjectsController — o Projeto Terapêutico versionado (spec 017, D299) e os
 * seus 2 catálogos (o "tipo de patologia" deriva dos CID-11 — não é catálogo).
 *
 *   GET  /api/admin/patients/:id/therapeutic-projects              (patient_therapeutic_project:read)
 *   POST /api/admin/patients/:id/therapeutic-projects              (…:create + patient_clinical:create no `new`; …:create + patient_clinical:update no `edit`)
 *   GET  /api/admin/patients/:id/therapeutic-projects/:vid         (…:read; `?purpose=export` → trilha export_pdf)
 *   POST /api/admin/patients/:id/therapeutic-projects/:vid/annul   (…:update)
 *   GET/POST  /api/admin/therapeutic-catalogs/:kind                (catalog_<kind>:read|create)
 *   PATCH     /api/admin/therapeutic-catalogs/:kind/:itemId        (catalog_<kind>:update)
 *   POST      /api/admin/therapeutic-catalogs/cascade              (objectives:read + activities:read; spec 091, DD-10)
 *   GET       /api/admin/therapeutic-catalogs/icd-categories?q=    (objectives:read)
 *   GET/POST/DELETE …/specific-objectives/:itemId/categories[/:code], …/activities/:itemId/categories[/:code]
 *
 * Sem DELETE em lugar nenhum: versão é imutável (lex C5) e catálogo é soft delete.
 * `clinicalContext`/`generalObjective`/`diagnoses`/`pathologyTypes` (capítulo CID-11 derivado) saem só
 * com `patient_clinical:read` — a projeção é o ponto único `projectTherapeuticVersionForActor`. Nenhum `reportError` abaixo
 * carrega `req.body`.
 */
/** Onde a trilha (`therapeuticTrailAction`, lex C6) lê os containers de contato EFETIVAMENTE servidos — ver `adminTherapeuticProjectsRoutes.ts`. */
export interface RequestWithTherapeuticContactContainers extends Request {
  therapeuticContactContainers?: string[];
}

export class AdminTherapeuticProjectsController {
  constructor(
    private readonly repo: TherapeuticProjectRepository = new TherapeuticProjectRepository(),
    private readonly catalogs: TherapeuticCatalogRepository = new TherapeuticCatalogRepository(),
    private readonly contacts: TherapeuticProjectContactsRepository = new TherapeuticProjectContactsRepository(),
    // Injetado LAZY (molde das outras 3 acima): construir aqui em cima tocaria o pool no
    // construtor sem repo (PatientCoverageEmergencyContactRepository NÃO tem getter preguiçoso).
    private readonly coverageContactsInjected: PatientCoverageEmergencyContactRepository | undefined,
    private readonly statusesInjected: TherapeuticProjectContactStatusRepository | undefined,
    private readonly remindersInjected: TherapeuticContactReminderRepository | undefined,
    private readonly serviceExitReasons: ServiceExitReasonReader = new ServiceExitReasonReader(),
    // 091 (composition root = `buildAdminTherapeuticProjectsController`, nas rotas): portas OBRIGATÓRIAS, sem default.
    private readonly cascadeUseCase: ResolveTherapeuticCatalogCascade,
    private readonly links: TherapeuticCatalogLinkPort,
    private readonly icdCategories: IcdCategoryLookupPort,
  ) {}

  private coverageContactsMemo?: PatientCoverageEmergencyContactRepository;
  /** lex-pr7 §alterado: só é criado (e só toca o pool) quando `create()` de fato precisa checar um `COVERAGE` ref. */
  private get coverageContacts(): PatientCoverageEmergencyContactRepository {
    return (this.coverageContactsMemo ??= this.coverageContactsInjected ?? new PatientCoverageEmergencyContactRepository());
  }

  private statusesMemo?: TherapeuticProjectContactStatusRepository;
  private remindersMemo?: TherapeuticContactReminderRepository;
  private get statuses(): TherapeuticProjectContactStatusRepository { return (this.statusesMemo ??= this.statusesInjected ?? new TherapeuticProjectContactStatusRepository()); }
  private get reminders(): TherapeuticContactReminderRepository { return (this.remindersMemo ??= this.remindersInjected ?? new TherapeuticContactReminderRepository()); }

  // `contactStatus` (spec 048) por versão: sem o uid de quem marcou; ordem fixa; vencimento no fuso do país.
  private async contactStatusOf(versions: readonly { id: string; country: string }[]): Promise<Map<string, ContactStatusView[]>> {
    const byVersion = await this.statuses.listByVersions(versions.map((v) => v.id));
    return new Map(versions.map((v) => [v.id, toContactStatusViews(byVersion.get(v.id) ?? [], v.country)]));
  }

  private actorUid(req: Request): string {
    return actorUidOf(req);
  }

  /**
   * Resolve os contatos de UMA versão + acumula os containers servidos em `req` para a trilha
   * (lex C6). Conserto 14/09 (achado do gate): `contactRefs`/`careTeamIds` (contrato
   * `therapeutic-project.md:41`) vêm da MESMA consulta de `contacts.resolve` — nunca uma 2ª
   * query — pra "Editar" a vigente reconstruir a seleção sem depender do `contacts` resolvido
   * (que some/redige nome-telefone, mas nunca o `kind`/`id`).
   */
  private async resolveContacts(
    req: RequestWithTherapeuticContactContainers,
    versionId: string,
    cells: readonly string[] | null | undefined,
  ): Promise<{ contacts: ResolvedTherapeuticContact[]; contactRefs: ContactRef[]; careTeamIds: string[] }> {
    const { contacts, containersServed, contactRefs, careTeamIds } = await this.contacts.resolve(versionId, cells);
    if (containersServed.size > 0) {
      const acc = new Set(req.therapeuticContactContainers ?? []);
      for (const c of containersServed) acc.add(c);
      req.therapeuticContactContainers = Array.from(acc);
    }
    return { contacts, contactRefs, careTeamIds };
  }

  /**
   * Listas de sinais da OM decifradas por versão (D842) — SÓ com `patient_clinical:read`: sem a célula nem a query roda, nem o KMS é tocado
   * (`null` = redigido; a projeção devolve `omSignals: null` + `redacted.clinical`). Com a célula, toda versão tem entrada (`[]` = sem lista).
   */
  private async omSignalsByVersion(cells: readonly string[] | null | undefined, versionIds: readonly string[]): Promise<Map<string, OmSignalsView[]> | null> {
    return canReadTherapeuticClinical(cells) ? this.repo.omSignalsOf(versionIds) : null;
  }

  /** GET /patients/:id/therapeutic-projects */
  async list(req: Request, res: Response): Promise<void> {
    const params = patientParamsSchema.safeParse(req.params);
    if (!params.success) {
      res.status(400).json({ success: false, error: 'Invalid params' });
      return;
    }
    try {
      const versions = await this.repo.listForPatient(params.data.id);
      const cells = cellsOfRequest(req);
      const [statusByVersion, contactReminderDates] = await Promise.all([this.contactStatusOf(versions), this.reminders.remainingReminderDates(params.data.id)]);
      const omByVersion = await this.omSignalsByVersion(cells, versions.map((v) => v.id));
      const projected = await Promise.all(
        versions.map(async (v) => {
          const { contacts, contactRefs, careTeamIds } = await this.resolveContacts(req, v.id, cells);
          return { ...projectTherapeuticVersionForActor(v, cells, omByVersion?.get(v.id) ?? null), contactRefs, careTeamIds, contacts, contactStatus: statusByVersion.get(v.id) ?? [] };
        }),
      );
      res.status(200).json({
        success: true,
        data: {
          versions: projected,
          // task 7.7: dono único é THERAPEUTIC_FIELD_CLASS (domain) — o front NÃO copia a lista,
          // lê aqui pra decidir quais campos da vigente renderizam como TEXTO na edição (D328/R5).
          fieldClass: { macro: [...THERAPEUTIC_FIELD_CLASS.MACRO], micro: [...THERAPEUTIC_FIELD_CLASS.MICRO] },
          // spec 048: datas reais dos lembretes que faltam no ciclo aberto (`null` = sem ciclo) — a confirmação ao criar usa.
          contactReminderDates,
        },
      });
    } catch (err: unknown) {
      const e = err instanceof Error ? err : new Error(String(err));
      reportError(e, { source: 'AdminTherapeuticProjectsController:list', patientId: params.data.id });
      if (err instanceof OmSignalsEncryptionError) {
        res.status(503).json({ success: false, error: 'Encryption service unavailable', code: 'UPSTREAM_UNAVAILABLE' });
        return;
      }
      res.status(500).json({ success: false, error: 'Failed to list therapeutic projects' });
    }
  }

  /** GET /patients/:id/therapeutic-projects/:vid */
  async get(req: Request, res: Response): Promise<void> {
    const params = versionParamsSchema.safeParse(req.params);
    if (!params.success) {
      res.status(400).json({ success: false, error: 'Invalid params' });
      return;
    }
    try {
      const version = await this.repo.findById(params.data.id, params.data.vid);
      if (!version) {
        res.status(404).json({ success: false, error: 'Therapeutic project version not found' });
        return;
      }
      const cells = cellsOfRequest(req);
      // lex C8(a): a permissão de leitura da versão ANTIGA é a MESMA da vigente — nenhum ramo
      // especial por `annulledAt`/"não é a última": a projeção e a resolução de contatos são
      // por CÉLULA, sempre, nunca por status da versão.
      const { contacts, contactRefs, careTeamIds } = await this.resolveContacts(req, version.id, cells);
      const contactStatus = (await this.contactStatusOf([version])).get(version.id) ?? [];
      const omByVersion = await this.omSignalsByVersion(cells, [version.id]);
      res.status(200).json({ success: true, data: { ...projectTherapeuticVersionForActor(version, cells, omByVersion?.get(version.id) ?? null), contactRefs, careTeamIds, contacts, contactStatus } });
    } catch (err: unknown) {
      if (err instanceof OmSignalsEncryptionError) {
        res.status(503).json({ success: false, error: 'Encryption service unavailable', code: 'UPSTREAM_UNAVAILABLE' });
        return;
      }
      const e = err instanceof Error ? err : new Error(String(err));
      reportError(e, { source: 'AdminTherapeuticProjectsController:get', patientId: params.data.id, versionId: params.data.vid });
      res.status(500).json({ success: false, error: 'Failed to load therapeutic project version' });
    }
  }

  /** POST /patients/:id/therapeutic-projects — `mode: 'new'` (major+1.0) | `mode: 'edit'` (minor+1). */
  async create(req: Request, res: Response): Promise<void> {
    const params = patientParamsSchema.safeParse(req.params);
    if (!params.success) {
      res.status(400).json({ success: false, error: 'Invalid params' });
      return;
    }
    const body = createTherapeuticProjectSchema.safeParse(req.body);
    if (!body.success) {
      invalidBody(res, body.error);
      return;
    }
    // lex C7: o corpo É texto clínico — a célula do container clínico é cumulativa à do projeto.
    const cells = cellsOfRequest(req);
    const missingClinicalCell = missingTherapeuticClinicalWriteCell(cells, body.data.mode === 'new' ? 'create' : 'update');
    if (missingClinicalCell) {
      res.status(403).json({ success: false, error: 'Forbidden', details: { cell: missingClinicalCell } });
      return;
    }
    // lex-pr7 §alterado: célula de escrita do projeto + célula de LEITURA da origem de cada
    // contato selecionado — quem não vê o familiar/cobertura/equipe não pode selecioná-lo.
    const missingCell = missingContactOriginCell(body.data.version.contactRefs, body.data.version.careTeamIds, cells);
    if (missingCell) {
      res.status(403).json({ success: false, error: 'Forbidden', details: { cell: missingCell } });
      return;
    }
    // contract `therapeutic-project.md:12`: COVERAGE exige `patient_care_team:read` A MAIS quando o
    // id referenciado é um contato DIRECT_PROFESSIONAL (mesma régua do `refuseDirectProfessionalWithoutCareTeam`
    // do support-network, lex C3) — quem não vê o profissional direto não pode selecioná-lo aqui também.
    const missingDirectProfessionalCell = await missingCoverageDirectProfessionalCell(
      body.data.version.contactRefs,
      cells,
      (id) => this.coverageContacts.getKind(params.data.id, id),
    );
    if (missingDirectProfessionalCell) {
      res.status(403).json({ success: false, error: 'Forbidden', details: { cell: missingDirectProfessionalCell } });
      return;
    }
    try {
      const actorUid = this.actorUid(req);
      const created = body.data.mode === 'new'
        ? await this.repo.createVersion({ mode: 'new', patientId: params.data.id, actorUid, cells, version: body.data.version })
        : await this.repo.createVersion({ mode: 'edit', patientId: params.data.id, actorUid, cells, fromVersionId: body.data.fromVersionId, version: body.data.version });
      // Conserto 14/09 (achado do gate): a versão recém-criada passa pelo MESMO `resolveContacts`
      // de `list`/`get` — nunca crua — pra "Editar" a vigente logo após salvar (antes do refetch)
      // partir com os contatos já resolvidos, e pra trilha do POST registrar os containers SERVIDOS
      // igual ao GET (contract `therapeutic-project.md` §POST).
      const { contacts, contactRefs, careTeamIds } = await this.resolveContacts(req, created.id, cells);
      const contactStatus = (await this.contactStatusOf([created])).get(created.id) ?? [];
      // A versão JÁ foi gravada: KMS fora na LEITURA da resposta não vira 503 (o cliente repetiria o POST e duplicaria a versão) — a lista sai
      // ausente e o painel a relê no refetch.
      const omByVersion = await this.omSignalsByVersion(cells, [created.id]).catch((e: unknown) => (e instanceof OmSignalsEncryptionError ? undefined : Promise.reject(e)));
      const createdOm = omByVersion === undefined ? undefined : omByVersion?.get(created.id) ?? null;
      res.status(201).json({ success: true, data: { ...projectTherapeuticVersionForActor(created, cells, createdOm), contactRefs, careTeamIds, contacts, contactStatus } });
    } catch (err: unknown) {
      if (err instanceof PatientNotFoundForProjectError) {
        res.status(404).json({ success: false, error: 'Patient not found', code: err.code });
        return;
      }
      // spec 048: "No necesita" é do Acesso Master — esconder no front não basta; o servidor recusa nomeando a célula.
      if (err instanceof WaiveContactForbiddenError) { res.status(403).json({ success: false, error: 'Forbidden', code: err.code, details: { cell: PT_WAIVE_CONTACT_CELL, fields: err.fields } }); return; }
      if (err instanceof SourceVersionNotFoundError) {
        res.status(404).json({ success: false, error: 'Source version not found', code: err.code });
        return;
      }
      // ADR-4/SUP-24: a versão existe mas não é mais a vigente — 409, nunca 422 (lex-pr7 contract §alterado).
      if (err instanceof VersionNotCurrentError) {
        res.status(409).json({ success: false, error: 'Only the current version can be edited', code: err.code });
        return;
      }
      // D328: só NOMES de campo — nunca o valor clínico enviado (lex #7 C7).
      if (err instanceof MacroFieldsLockedError) {
        res.status(422).json({ success: false, error: 'Macro fields are locked outside of a new version', code: err.code, details: { fields: err.fields } });
        return;
      }
      // lex #7 C7: só `kind`/`id` — nunca nome/telefone do contato (nem no erro, nem no log).
      if (err instanceof ContactInactiveError) {
        res.status(422).json({ success: false, error: 'Selected contact is inactive', code: err.code, details: { kind: err.kind, id: err.id } });
        return;
      }
      if (err instanceof ContactNotFoundError) {
        res.status(404).json({ success: false, error: 'Selected contact not found', code: err.code, details: { kind: err.kind, id: err.id } });
        return;
      }
      if (err instanceof ServiceNotOfPatientError) {
        res.status(422).json({ success: false, error: 'contractedServiceId does not belong to this patient', code: err.code });
        return;
      }
      if (err instanceof CatalogItemsUnknownError) {
        res.status(422).json({ success: false, error: 'Unknown or inactive catalog item(s)', code: err.code, details: { kind: err.kind, ids: err.ids } });
        return;
      }
      // 091 §9.4: erros do bloco por diagnóstico — só índice (e ids de catálogo), nunca URI nem texto.
      if (PLAN_ERRORS.some((type) => err instanceof type)) {
        const { code, diagnosisIndex, ids } = err as { code: string; diagnosisIndex: number; ids?: readonly string[] };
        res.status(422).json({ success: false, error: 'Invalid diagnosis plan', code, details: { diagnosisIndex, ...(ids ? { ids } : {}) } });
        return;
      }
      if (err instanceof PlanFormatMismatchError) {
        res.status(422).json({ success: false, error: 'Body format differs from the source version', code: err.code });
        return;
      }
      // Sem `details`: a URI é dado clínico — só o tipo do erro sai (T7 da terminologia).
      if (err instanceof DiagnosisUnknownError) {
        res.status(422).json({ success: false, error: 'Unknown diagnosis', code: err.code });
        return;
      }
      if (err instanceof TerminologyUnavailableError) {
        res.status(503).json({ success: false, error: err.message, code: 'TERMINOLOGY_UNAVAILABLE' });
        return;
      }
      // D842: lista de sinais da OM — texto clínico: o erro leva só a regra, o motivo, o índice e o id/tipo do item; NUNCA o rótulo.
      if (err instanceof OmSignalsInvalidError) {
        res.status(422).json({ success: false, error: 'Invalid OM signals', code: err.code, details: { reason: err.reason, itemIndex: err.itemIndex } });
        return;
      }
      if (err instanceof OmSignalsItemInvalidError) {
        res.status(422).json({ success: false, error: 'OM signals item is not an OM item of the plan', code: err.code, details: { itemKind: err.itemKind, itemId: err.itemId } });
        return;
      }
      // KMS fora ao cifrar a lista: upstream retentável (nada foi gravado), nunca 500.
      if (err instanceof OmSignalsEncryptionError) {
        res.status(503).json({ success: false, error: 'Encryption service unavailable', code: 'UPSTREAM_UNAVAILABLE' });
        return;
      }
      const e = err instanceof Error ? err : new Error(String(err));
      reportError(e, { source: 'AdminTherapeuticProjectsController:create', patientId: params.data.id, mode: body.data.mode });
      res.status(500).json({ success: false, error: 'Failed to create therapeutic project version' });
    }
  }

  /** POST /patients/:id/therapeutic-projects/:vid/annul (lex C5) */
  async annul(req: Request, res: Response): Promise<void> {
    const params = versionParamsSchema.safeParse(req.params);
    if (!params.success) {
      res.status(400).json({ success: false, error: 'Invalid params' });
      return;
    }
    const body = annulTherapeuticProjectSchema.safeParse(req.body);
    if (!body.success) {
      invalidBody(res, body.error);
      return;
    }
    try {
      const annulled = await this.repo.annul(params.data.id, params.data.vid, this.actorUid(req), body.data.reason);
      if (!annulled) {
        res.status(404).json({ success: false, error: 'Therapeutic project version not found or already annulled' });
        return;
      }
      res.status(200).json({ success: true, data: projectTherapeuticVersionForActor(annulled, cellsOfRequest(req)) });
    } catch (err: unknown) {
      const e = err instanceof Error ? err : new Error(String(err));
      reportError(e, { source: 'AdminTherapeuticProjectsController:annul', patientId: params.data.id, versionId: params.data.vid });
      res.status(500).json({ success: false, error: 'Failed to annul therapeutic project version' });
    }
  }

  // ── Catálogos ───────────────────────────────────────────────────────────────────────────

  /**
   * Roda UM handler de catálogo: só `try` + tabela erro→status (091, sem cadeia de `instanceof`). O que a tabela
   * não conhece vai a `reportError` (sem corpo, sem URI) e vira 500.
   */
  private async guarded(res: Response, ctx: { source: string; failure: string } & Record<string, unknown>, run: () => Promise<void>): Promise<void> {
    try {
      await run();
    } catch (err: unknown) {
      const rule = CATALOG_ERROR_RULES.find((r) => err instanceof r.type);
      if (rule) {
        res.status(rule.status).json({ success: false, ...rule.describe(err as Error) });
        return;
      }
      const { source, failure, ...rest } = ctx;
      reportError(err instanceof Error ? err : new Error(String(err)), { source: `AdminTherapeuticProjectsController:${source}`, ...rest });
      res.status(500).json({ success: false, error: failure });
    }
  }

  private static badParams(res: Response): void {
    res.status(400).json({ success: false, error: 'Invalid params' });
  }

  /** GET /therapeutic-catalogs/<kind>?includeInactive&categoryCode&objectiveId — o `kind` vem da ROTA (célula literal), não de param. */
  async listCatalog(kind: AdminCatalogKind, req: Request, res: Response): Promise<void> {
    const query = parseCatalogListQuery(req.query);
    if (!query.success) {
      invalidBody(res, query.error);
      return;
    }
    await this.guarded(res, { source: 'listCatalog', failure: 'Failed to list catalog', kind }, async () => {
      const items = await this.catalogs.list(kind, query.data);
      res.status(200).json({ success: true, data: { kind, items } });
    });
  }

  /** GET /therapeutic-catalogs/service-exit-reasons/options — só ativos, para quem registra a troca (patient_services:read). */
  async listServiceExitReasonOptions(_req: Request, res: Response): Promise<void> {
    await this.guarded(res, { source: 'listServiceExitReasonOptions', failure: 'Failed to list service exit reason options' }, async () => {
      const items = await this.serviceExitReasons.listActiveOptions(DatabaseConnection.getInstance().getPool());
      res.status(200).json({ success: true, data: { items } });
    });
  }

  /** POST /therapeutic-catalogs/<kind> — o schema vem do `kind` da rota (`serviceCode` em objetivos; `objectiveId`/`suggestedFrequency` em atividades). */
  async createCatalogItem(kind: AdminCatalogKind, req: Request, res: Response): Promise<void> {
    const body = createCatalogItemSchemaFor(kind).safeParse(req.body);
    if (!body.success) {
      invalidBody(res, body.error);
      return;
    }
    await this.guarded(res, { source: 'createCatalogItem', failure: 'Failed to create catalog item', kind }, async () => {
      const item = await this.catalogs.create(kind, { ...body.data, actorUid: this.actorUid(req) });
      res.status(201).json({ success: true, data: item });
    });
  }

  /** PATCH /therapeutic-catalogs/<kind>/:itemId */
  async updateCatalogItem(kind: AdminCatalogKind, req: Request, res: Response): Promise<void> {
    const params = catalogItemParamsSchema.safeParse(req.params);
    if (!params.success) {
      AdminTherapeuticProjectsController.badParams(res);
      return;
    }
    const body = updateCatalogItemSchemaFor(kind).safeParse(req.body);
    if (!body.success) {
      invalidBody(res, body.error);
      return;
    }
    await this.guarded(res, { source: 'updateCatalogItem', failure: 'Failed to update catalog item', kind, itemId: params.data.itemId }, async () => {
      const item = await this.catalogs.update(kind, params.data.itemId, { ...body.data, actorUid: this.actorUid(req) });
      if (!item) {
        res.status(404).json({ success: false, error: 'Catalog item not found' });
        return;
      }
      res.status(200).json({ success: true, data: item });
    });
  }

  // ── Cascata e vínculos por categoria CID-11 (091, §9.4) ─────────────────────────────────

  /** POST /therapeutic-catalogs/cascade — URIs no corpo (DD-10); o servidor resolve URI→categoria. Nunca loga o corpo. */
  async cascade(req: Request, res: Response): Promise<void> {
    const body = cascadeRequestSchema.safeParse(req.body);
    if (!body.success) {
      invalidBody(res, body.error);
      return;
    }
    await this.guarded(res, { source: 'cascade', failure: 'Failed to resolve catalog cascade' }, async () => {
      res.status(200).json({ success: true, data: await this.cascadeUseCase.execute(body.data) });
    });
  }

  /** GET /therapeutic-catalogs/icd-categories?q= — só categorias (stem de 4 caracteres) do release corrente, ≤20. */
  async searchIcdCategories(req: Request, res: Response): Promise<void> {
    const query = icdCategorySearchQuerySchema.safeParse(req.query);
    if (!query.success) {
      invalidBody(res, query.error);
      return;
    }
    await this.guarded(res, { source: 'searchIcdCategories', failure: 'Failed to search ICD categories' }, async () => {
      res.status(200).json({ success: true, data: await this.icdCategories.search(query.data.q) });
    });
  }

  /** GET …/<owner>/:itemId/categories */
  async listCategoryLinks(owner: CategoryLinkOwner, req: Request, res: Response): Promise<void> {
    const params = catalogItemParamsSchema.safeParse(req.params);
    if (!params.success) {
      AdminTherapeuticProjectsController.badParams(res);
      return;
    }
    await this.guarded(res, { source: 'listCategoryLinks', failure: 'Failed to list category links', owner, itemId: params.data.itemId }, async () => {
      const data = await CATEGORY_LINK_OPERATIONS[owner].list(this.links, params.data.itemId);
      res.status(200).json({ success: true, data });
    });
  }

  /** POST …/<owner>/:itemId/categories `{ code }` */
  async addCategoryLink(owner: CategoryLinkOwner, req: Request, res: Response): Promise<void> {
    const params = catalogItemParamsSchema.safeParse(req.params);
    if (!params.success) {
      AdminTherapeuticProjectsController.badParams(res);
      return;
    }
    const body = categoryLinkBodySchema.safeParse(req.body);
    if (!body.success) {
      invalidBody(res, body.error);
      return;
    }
    await this.guarded(res, { source: 'addCategoryLink', failure: 'Failed to link category', owner, itemId: params.data.itemId }, async () => {
      const data = await CATEGORY_LINK_OPERATIONS[owner].add(this.links, params.data.itemId, body.data.code, this.actorUid(req));
      res.status(201).json({ success: true, data });
    });
  }

  /** DELETE …/<owner>/:itemId/categories/:code */
  async removeCategoryLink(owner: CategoryLinkOwner, req: Request, res: Response): Promise<void> {
    const params = categoryLinkParamsSchema.safeParse(req.params);
    if (!params.success) {
      AdminTherapeuticProjectsController.badParams(res);
      return;
    }
    await this.guarded(res, { source: 'removeCategoryLink', failure: 'Failed to unlink category', owner, itemId: params.data.itemId }, async () => {
      const data = await CATEGORY_LINK_OPERATIONS[owner].remove(this.links, params.data.itemId, params.data.code);
      res.status(200).json({ success: true, data });
    });
  }
}

// ── Tabelas (Strategy por entrada, sem cadeia de if) ────────────────────────────────────────

/** De quem é o vínculo com a categoria: do objetivo ou da atividade (a rota decide; nunca o cliente). */
export type CategoryLinkOwner = 'objective' | 'activity';

const CATEGORY_LINK_OPERATIONS: Readonly<Record<CategoryLinkOwner, {
  list: (links: TherapeuticCatalogLinkPort, id: string) => Promise<unknown>;
  add: (links: TherapeuticCatalogLinkPort, id: string, code: string, actorUid: string) => Promise<unknown>;
  remove: (links: TherapeuticCatalogLinkPort, id: string, code: string) => Promise<unknown>;
}>> = {
  objective: {
    list: (l, id) => l.listObjectiveCategories(id),
    add: (l, id, code, uid) => l.addObjectiveCategory(id, code, uid),
    remove: (l, id, code) => l.removeObjectiveCategory(id, code),
  },
  activity: {
    list: (l, id) => l.listActivityCategories(id),
    add: (l, id, code, uid) => l.addActivityCategory(id, code, uid),
    remove: async (l, id, code) => l.removeActivityCategory(id, code),
  },
};

/**
 * Tabela erro→status do catálogo, da cascata e dos vínculos (091, §9.4). Corpo = só o tipo do erro: nenhum id, URI
 * ou texto é ecoado (a URI é dado clínico). `describe` devolve `{ error, code }`.
 */
interface CatalogErrorRule {
  readonly type: new (...args: never[]) => Error;
  readonly status: number;
  readonly describe: (err: Error) => { error: string; code: string };
}
const codeOf = (err: Error): string => (err as Error & { code: string }).code;
const rule = (type: CatalogErrorRule['type'], status: number, error: string): CatalogErrorRule => ({ type, status, describe: (e) => ({ error, code: codeOf(e) }) });
const PLAN_ERRORS = [PlanObjectiveInvalidError, PlanActivityInvalidError, PlanBlockIncompleteError, PlanBlockWithoutCatalogError] as const;

const CATALOG_ERROR_RULES: readonly CatalogErrorRule[] = [
  rule(CatalogLabelTakenError, 409, 'An active item with this label already exists'),
  rule(CatalogItemNeedsOwnerError, 422, 'An active item needs its owner (service or objective)'),
  rule(CatalogObjectiveInvalidError, 422, 'Unknown objective'),
  rule(CatalogServiceInvalidError, 422, 'Unknown service'),
  rule(ActivityCategoriesOutsideObjectiveError, 409, 'The activity has categories the new objective does not have'),
  rule(IcdCategoryNotInObjectiveError, 422, 'Category is not among the objective categories'),
  rule(IcdCategoryAlreadyLinkedError, 409, 'Category already linked'),
  rule(InvalidIcdCategoryCodeError, 422, 'Invalid ICD category'),
  rule(CatalogLinkOwnerNotFoundError, 404, 'Catalog item not found'),
  rule(DiagnosisUnknownError, 422, 'Unknown diagnosis'),
  { type: TerminologyUnavailableError, status: 503, describe: (e) => ({ error: e.message, code: 'TERMINOLOGY_UNAVAILABLE' }) },
];
