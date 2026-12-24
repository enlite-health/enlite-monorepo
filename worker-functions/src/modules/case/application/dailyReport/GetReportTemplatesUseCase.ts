/**
 * GetReportTemplatesUseCase — `GET /api/workers/me/daily-report-templates?from&to` (spec 092, DC-2/DC-4).
 *
 * Uma entrada por guarda do prestador na janela (a expansão do itinerário, F-5): `occurrenceId`, o PTI vigente DO SERVIÇO DA GUARDA na data
 * (`projectInForceFor`, nunca o do paciente), o prazo e os itens perguntáveis. Sem `patient_id`, sem diagnóstico, sem contexto clínico (DF-7):
 * a entrada do molde é só objetivo/atividade do catálogo.
 */
import type { DailyReportPort, GuardOccurrence, ProjectVersionRef, ServiceFacts } from '../ports/DailyReportPort';
import { ReportDue, type TemplateActivity, type TemplateObjective, type UnaskedActivity } from '../../domain/DailyReport';
import { ageRangeOf, type AgeRange } from '../../domain/ageRange';
import { projectInForceFor } from '../../domain/TherapeuticProjectVigencia';
import { addDaysToDateString } from '../../domain/itineraryEvents';
import { AccountInactiveError } from '../GetWorkerItineraryUseCase';
import { templateFrom, templateInputsOf, type TemplateInputs } from './templateAssembler';
import type { ScaleCatalog } from '../../domain/DailyReport';

/** Janela máxima do contrato: 9 dias corridos (ontem..hoje+7). */
export const MAX_TEMPLATE_WINDOW_DAYS = 9;

export class InvalidTemplateWindowError extends Error {
  constructor() {
    super('invalid_window');
    this.name = 'InvalidTemplateWindowError';
  }
}

export interface ReportTemplateItem {
  occurrenceId: string;
  ptiVersionId: string | null;
  dueAt: string;
  /** Último instante em que o servidor aceita o informe (`ReportDue.acceptUntil`): o app não soma 7 dias por conta própria (DC-7). */
  acceptUntil: string;
  objectives: readonly TemplateObjective[];
  activities: readonly TemplateActivity[];
  /** What the patient plan shows besides `activities` (spec 133 B4). */
  unaskedActivities: readonly UnaskedActivity[];
  serviceCode: string;
  requiredProfessions: readonly string[] | null;
  ageRange: AgeRange | null;
}

interface GuardRead {
  guard: GuardOccurrence;
  inputs: TemplateInputs | null;
  facts: ServiceFacts;
}

export interface ReportTemplates {
  items: ReportTemplateItem[];
  /** Patients whose project went out in `items`, once each: for the access trail only, never for the response. */
  planPatientIds: string[];
}

export class GetReportTemplatesUseCase {
  constructor(private readonly port: DailyReportPort) {}

  async execute(args: { uid: string; from: string; to: string; today: string }): Promise<ReportTemplates> {
    if (args.from > args.to || addDaysToDateString(args.from, MAX_TEMPLATE_WINDOW_DAYS - 1) < args.to) throw new InvalidTemplateWindowError();
    // Transação só LÊ (inclui o rótulo da OM ainda cifrado); o KMS roda depois dela, sem conexão aberta (DC-20).
    const read = await this.port.run(async (tx) => {
      const workerId = await tx.workerIdByUid(args.uid);
      if (workerId === null) throw new AccountInactiveError();
      const guards = (await tx.guardsOf(workerId, args.today)).filter((g) => g.onDate >= args.from && g.onDate <= args.to);
      const catalog = await tx.scaleCatalog();
      const versionsByService = new Map<string, ProjectVersionRef[]>();
      const facts = await tx.serviceFactsOf(guards.map((g) => g.serviceId));
      const perGuard: GuardRead[] = [];
      for (const g of guards) {
        const versions = await this.versionsOf(tx, versionsByService, g);
        perGuard.push({ guard: g, inputs: await templateInputsOf(tx, projectInForceFor(versions, g.serviceId, g.onDate)), facts: facts.get(g.serviceId) as ServiceFacts });
      }
      return { catalog, perGuard };
    });
    return {
      items: await this.assemble(read.catalog, read.perGuard, args.today),
      planPatientIds: [...new Set(read.perGuard.filter((g) => g.inputs !== null).map((g) => g.facts.patientId))],
    };
  }

  private async assemble(catalog: ScaleCatalog, perGuard: readonly GuardRead[], today: string): Promise<ReportTemplateItem[]> {
    const items: ReportTemplateItem[] = [];
    for (const { guard: g, inputs, facts } of perGuard) {
      const template = templateFrom(inputs, catalog, inputs ? await this.port.openOmLabels(inputs.omOptions) : new Map());
      const due = ReportDue.of(g.endsAt);
      items.push({
        occurrenceId: g.occurrenceId,
        ptiVersionId: template.ptiVersionId,
        dueAt: due.dueAt.toISOString(),
        acceptUntil: due.acceptUntil.toISOString(),
        objectives: template.objectives,
        activities: template.activities,
        unaskedActivities: template.unaskedActivities,
        serviceCode: facts.serviceCode,
        requiredProfessions: facts.requiredProfessions,
        ageRange: ageRangeOf(facts.birthDate, today),
      });
    }
    return items;
  }

  private async versionsOf(
    tx: Parameters<Parameters<DailyReportPort['run']>[0]>[0],
    memo: Map<string, ProjectVersionRef[]>,
    g: GuardOccurrence,
  ): Promise<ProjectVersionRef[]> {
    const known = memo.get(g.serviceId);
    if (known) return known;
    const loaded = await tx.projectVersionsOfService(g.serviceId);
    memo.set(g.serviceId, loaded);
    return loaded;
  }
}
