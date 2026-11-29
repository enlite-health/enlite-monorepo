import type { Pool, PoolClient } from 'pg';
import { DatabaseConnection } from '@shared/database/DatabaseConnection';
import { withActorContext } from '@shared/database/actorContext';
import {
  nextMajor,
  nextMinorOf,
  sortByCreatedDesc,
  versionLabel,
  currentVersionOf,
  layoutNameOf,
  objectivesLayoutFor,
  type CatalogSnapshotItem,
  type ContactRef,
  type PathologySegment,
  type TherapeuticCatalogSnapshotItem,
  type TherapeuticDiagnosis,
  type TherapeuticModality,
  type TherapeuticProjectVersion,
  type VersionObjectivesBody,
  type SnapshotColumns,
} from '../domain/TherapeuticProject';
import type { DiagnosisPlanInput, DiagnosisPlanSnapshot } from '../domain/TherapeuticDiagnosisPlan';
import { BuildDiagnosisPlans } from '../application/buildDiagnosisPlans';
import { ResolveDiagnosisCategories } from '../application/resolveDiagnosisCategories';
import { PgTherapeuticCatalogCascade } from './PgTherapeuticCatalogCascade';
import { TherapeuticProjectContactStatusRepository } from './TherapeuticProjectContactStatusRepository';
import { TherapeuticContactReminderRepository } from './TherapeuticContactReminderRepository';
import { planContactStatuses, type ContactStatusMap } from '../domain/TherapeuticContactStatus';
import { canWaiveContact } from '../application/therapeuticProjectAccess';
import { createTerminologyPort } from '@modules/terminology/infrastructure/TerminologyPortFactory';
import type { TerminologyPort } from '@modules/terminology/domain/TerminologyPort';
import { derivePathologySegments } from '../application/pathologySegments';
import { TherapeuticProjectOmSignalsStore } from './TherapeuticProjectOmSignalsStore';
import type { OmSignalsItemInput, OmSignalsView } from '../domain/TherapeuticOmSignals';

interface VersionRow {
  id: string;
  patient_id: string;
  major: number;
  minor: number;
  edited_from_version_id: string | null;
  contracted_service_id: string;
  contracted_service_code: string;
  modality: TherapeuticModality | null;
  diagnoses: TherapeuticDiagnosis[];
  clinical_context: string;
  general_objective: string;
  specific_objectives: TherapeuticCatalogSnapshotItem[];
  activities: TherapeuticCatalogSnapshotItem[];
  pathology_types: PathologySegment[];
  /** `NULL` em versão anterior à 496 (spec 030) e em todo versão do formato por diagnóstico (091). */
  segment: CatalogSnapshotItem | null;
  /** Blocos por diagnóstico (091); `NULL` = formato plano (antigo). */
  diagnosis_plans?: DiagnosisPlanSnapshot[] | null;
  start_date: string;
  end_date: string;
  annulled_at: string | null;
  annulled_by: string | null;
  annulled_by_name: string | null;
  annul_reason: string | null;
  country: string;
  created_by: string;
  created_by_name: string | null;
  created_at: string;
}

export interface TherapeuticProjectBaseInput {
  contractedServiceId: string;
  modality: TherapeuticModality;
  diagnoses: TherapeuticDiagnosis[];
  clinicalContext: string;
  generalObjective: string;
  startDate: string;
  endDate: string;
  /** MICRO (D328/SUP-24) — só ids; a linha de origem tem de estar ATIVA (trigger 429). */
  contactRefs: ContactRef[];
  careTeamIds: string[];
  /** spec 048: estado explícito por campo ("Todavía no hay registro" / "No necesita"); `{}` = nenhum. */
  contactStatus: ContactStatusMap;
  /** Lista de sinais da OM (D842, DC-19): ausente = herdar da origem (só `edit`; em `new` = nenhuma); presente = exatamente esse conjunto. */
  omSignals?: readonly OmSignalsItemInput[];
}

/** `mode:'edit'` (091, §9.4): a forma-base + ids planos OU blocos por diagnóstico, no formato da origem (senão 422 `ptp_format_mismatch`). */
export type TherapeuticProjectVersionInput = TherapeuticProjectBaseInput & VersionObjectivesBody;

/** `mode:'new'` (091): sempre por diagnóstico — o `{id,label}` dos itens é congelado AQUI, do catálogo ativo do serviço. */
export type NewTherapeuticProjectVersionInput = TherapeuticProjectBaseInput & { diagnosisPlans: DiagnosisPlanInput[] };

/** `cells`: células do ator (D113: `null`/ausente = o engine não decidiu → passa). Só decide `NOT_NEEDED` novo. */
export type CreateVersionCommand =
  | { mode: 'new'; patientId: string; actorUid: string; cells?: readonly string[] | null; version: NewTherapeuticProjectVersionInput }
  | { mode: 'edit'; patientId: string; actorUid: string; cells?: readonly string[] | null; fromVersionId: string; version: TherapeuticProjectVersionInput };


export * from './therapeuticProjectErrors';
import {
  isServiceOfOtherPatient, isContactInactiveViolation, isForeignKeyViolation, ServiceNotOfPatientError, SourceVersionNotFoundError,
  VersionNotCurrentError, MacroFieldsLockedError, PatientNotFoundForProjectError, ContactInactiveError, ContactNotFoundError, WaiveContactForbiddenError,
} from './therapeuticProjectErrors';
import { utcCivilDayOf } from '@shared/locale/civilClock';

const CONTACT_COLUMN: Record<'RESPONSIBLE' | 'EXTERNAL' | 'COVERAGE' | 'CARE_TEAM', string> = {
  RESPONSIBLE: 'responsible_id',
  EXTERNAL: 'external_contact_id',
  COVERAGE: 'coverage_contact_id',
  CARE_TEAM: 'professional_id',
};

// `date` chega como Date pelo driver quando não há tipo customizado; a API fala ISO yyyy-mm-dd.
const isoDate = (v: unknown): string => (v instanceof Date ? utcCivilDayOf(v) : String(v));
const isoTs = (v: unknown): string | null => (v == null ? null : v instanceof Date ? v.toISOString() : String(v));

// Só o NOME do autor — nunca o e-mail como fallback (o e-mail do staff é dado pessoal do colaborador e
// sairia para qualquer ator com a célula do projeto). Sem display_name a tela mostra "—" (SUP-14).
const SELECT_VERSION = `
  SELECT v.*,
         (SELECT u.display_name FROM users u WHERE u.firebase_uid = v.created_by) AS created_by_name,
         (SELECT u.display_name FROM users u WHERE u.firebase_uid = v.annulled_by) AS annulled_by_name
    FROM patient_therapeutic_projects v`;

/** Ids do plano GRAVADO (derivados pela Strategy do formato: por diagnóstico ou plano) — o que a lista de sinais pode referenciar. */
function planItemIdsOf(columns: SnapshotColumns): { objectiveIds: Set<string>; activityIds: Set<string> } {
  const flat = objectivesLayoutFor(layoutNameOf(columns.diagnosisPlans)).project(columns);
  return { objectiveIds: new Set(flat.specificObjectives.map((o) => o.id)), activityIds: new Set(flat.activities.map((a) => a.id)) };
}

function toVersion(r: VersionRow): TherapeuticProjectVersion {
  return {
    id: r.id,
    patientId: r.patient_id,
    major: r.major,
    minor: r.minor,
    version: versionLabel(r.major, r.minor),
    editedFromVersionId: r.edited_from_version_id,
    contractedServiceId: r.contracted_service_id,
    contractedServiceCode: r.contracted_service_code,
    modality: r.modality ?? null,
    diagnoses: r.diagnoses,
    clinicalContext: r.clinical_context,
    generalObjective: r.general_objective,
    specificObjectives: r.specific_objectives,
    activities: r.activities,
    pathologyTypes: r.pathology_types,
    segment: r.segment ?? null,
    diagnosisPlans: r.diagnosis_plans ?? null,
    objectivesLayout: layoutNameOf(r.diagnosis_plans),
    startDate: isoDate(r.start_date),
    endDate: isoDate(r.end_date),
    annulledAt: isoTs(r.annulled_at),
    annulledBy: r.annulled_by,
    annulledByName: r.annulled_by_name ?? null,
    annulReason: r.annul_reason,
    createdBy: r.created_by,
    createdByName: r.created_by_name,
    createdAt: isoTs(r.created_at) as string,
    country: r.country,
  };
}

/**
 * Versões do projeto terapêutico (migration 416). Toda escrita passa por `withActorContext`
 * (D95; lex C3) — a transação leva o país da request, senão a policy da 411 recusa (o 500 que a
 * stage mediu no serviço contratado). O número da versão é decidido DENTRO da transação, com o
 * paciente travado (`SELECT ... FOR UPDATE`): dois "Novo" concorrentes não geram a mesma 2.0.
 */
export class TherapeuticProjectRepository {
  private poolMemo?: Pool;

  constructor(
    /** Resolve o capítulo CID-11 de cada diagnóstico — o "tipo de patologia" é derivado, não escolhido. */
    private readonly terminology: TerminologyPort = createTerminologyPort(process.env),
    private readonly statuses: TherapeuticProjectContactStatusRepository = new TherapeuticProjectContactStatusRepository(),
    private readonly reminders: TherapeuticContactReminderRepository = new TherapeuticContactReminderRepository(),
    /** Lista de sinais da OM (cifrada, migration 601): a store cifra FORA da transação e grava DENTRO dela (DC-20). */
    private readonly omSignals: TherapeuticProjectOmSignalsStore = new TherapeuticProjectOmSignalsStore(),
  ) {}

  private get pool(): Pool {
    this.poolMemo ??= DatabaseConnection.getInstance().getPool();
    return this.poolMemo;
  }

  /** Todas as versões do paciente (anuladas incluídas — a lista mostra o estado), mais recente primeiro. */
  async listForPatient(patientId: string, cli: Pool | PoolClient = this.pool): Promise<TherapeuticProjectVersion[]> {
    const res = await cli.query<VersionRow>(`${SELECT_VERSION} WHERE v.patient_id = $1`, [patientId]);
    return sortByCreatedDesc(res.rows.map(toVersion));
  }

  /** Listas de sinais da OM DECIFRADAS de várias versões (D842). O chamador só invoca com `patient_clinical:read`. */
  omSignalsOf(versionIds: readonly string[]): Promise<Map<string, OmSignalsView[]>> {
    return this.omSignals.read(this.pool, versionIds);
  }

  async findById(patientId: string, versionId: string): Promise<TherapeuticProjectVersion | null> {
    const res = await this.pool.query<VersionRow>(`${SELECT_VERSION} WHERE v.patient_id = $1 AND v.id = $2`, [patientId, versionId]);
    return res.rows[0] ? toVersion(res.rows[0]) : null;
  }

  async createVersion(cmd: CreateVersionCommand): Promise<TherapeuticProjectVersion> {
    // DC-20: KMS (rede) ANTES de qualquer transação — dentro dela seguraria `SELECT … FOR UPDATE` e uma das 5 conexões do pool.
    const omEncrypted = await this.omSignals.encrypt(cmd.version.omSignals);
    try {
      const row = await withActorContext(this.pool, async (cli) => {
        // As 4 FKs de contato da 429 (`ptpc_resp_fk`/`ptpc_ext_fk`/`ptpc_cov_fk`/`ptpc_pro_fk`) são
        // DEFERRABLE INITIALLY DEFERRED — necessário para a purga de paciente (`PatientTestFixtureService`)
        // cascatear sem estourar pela ORDEM das duas cascatas convergentes (ver migration 429). Mas
        // adiada, o 23503 de um `id` que não é uma linha ATIVA deste paciente só apareceria no COMMIT,
        // fora do try/catch por linha de `insertContacts` — virava 500 em vez do 404 do contrato.
        // Tornar IMEDIATA aqui, só para ESTA transação de escrita, devolve o erro para dentro do INSERT.
        await cli.query(
          'SET CONSTRAINTS ptpc_resp_fk, ptpc_ext_fk, ptpc_cov_fk, ptpc_pro_fk IMMEDIATE',
        );
        // Trava o paciente: a numeração é lida e gravada na MESMA transação. Zero linhas = paciente
        // inexistente OU invisível sob a RLS — 404 nos dois casos (nunca dizer qual).
        const lock = await cli.query('SELECT id FROM patients WHERE id = $1 FOR UPDATE', [cmd.patientId]);
        if (lock.rows.length === 0) throw new PatientNotFoundForProjectError();
        const existing = await this.listForPatient(cmd.patientId, cli);

        // spec 048: o status da nova versão herda da VIGENTE (nos dois modos). "No necesita" NOVO exige a célula —
        // checado ANTES de qualquer INSERT (a transação inteira some junto, de todo jeito).
        const vigente = currentVersionOf(existing);
        const previousStatuses = vigente ? (await this.statuses.listByVersions([vigente.id], cli)).get(vigente.id) ?? [] : [];
        const statusPlan = planContactStatuses(cmd.version.contactStatus, previousStatuses, cmd.actorUid);
        if (statusPlan.newlyWaived.length > 0 && !canWaiveContact(cmd.cells)) {
          throw new WaiveContactForbiddenError(statusPlan.newlyWaived);
        }

        let number: { major: number; minor: number };
        let editedFrom: string | null = null;
        // Snapshot de objetivos/atividades/segmento/blocos: `new` monta do catálogo ativo DO SERVIÇO (091, §9.6);
        // `edit` COPIA o da origem pela Strategy do formato dela (DD-6), sem reler o catálogo.
        let columns: SnapshotColumns;
        if (cmd.mode === 'new') {
          number = nextMajor(existing);
          columns = await this.newSnapshot(cli, cmd.patientId, cmd.version);
        } else {
          const source = existing.find((v) => v.id === cmd.fromVersionId && v.annulledAt === null);
          if (!source) throw new SourceVersionNotFoundError();
          // ADR-4/SUP-24: só a VIGENTE (created_at mais recente entre as não-anuladas) pode ser
          // editada — 409, nunca "edita como se fosse a última minor da major".
          const current = currentVersionOf(existing);
          if (!current || current.id !== source.id) throw new VersionNotCurrentError();
          const layout = objectivesLayoutFor(source.objectivesLayout);
          layout.assertAccepts(cmd.version);
          // D328: MACRO só muda em versão NOVA — edição recusa alteração de MACRO (422, só nomes).
          const changedMacro = layout.macroChanged(source, cmd.version);
          if (changedMacro.length > 0) throw new MacroFieldsLockedError(changedMacro);
          number = nextMinorOf(existing, source.major);
          editedFrom = source.id;
          columns = layout.copyFromOrigin(source);
        }

        // O tipo de patologia é DERIVADO dos CID-11 (capítulo, via porta de terminologia) — D163/D164.
        const pathologyTypes = await derivePathologySegments(this.terminology, cmd.version.diagnoses);

        const ins = await cli.query<{ id: string }>(
          `INSERT INTO patient_therapeutic_projects
             (patient_id, major, minor, edited_from_version_id, contracted_service_id, diagnoses,
              clinical_context, general_objective, specific_objectives, activities, pathology_types,
              start_date, end_date, created_by, modality, segment, diagnosis_plans)
           VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9::jsonb, $10::jsonb, $11::jsonb, $12, $13, $14, $15, $16::jsonb, $17::jsonb)
           RETURNING id`,
          [
            cmd.patientId, number.major, number.minor, editedFrom, cmd.version.contractedServiceId,
            JSON.stringify(cmd.version.diagnoses), cmd.version.clinicalContext, cmd.version.generalObjective,
            JSON.stringify(columns.specificObjectives), JSON.stringify(columns.activities), JSON.stringify(pathologyTypes),
            cmd.version.startDate, cmd.version.endDate, cmd.actorUid, cmd.version.modality,
            columns.segment === null ? null : JSON.stringify(columns.segment),
            columns.diagnosisPlans === null ? null : JSON.stringify(columns.diagnosisPlans),
          ],
        );
        // SUP-26: a ligação só nasce NESTA transação, com a versão já gravada — nunca "adicionar
        // depois" numa versão antiga. Erro daqui vira 422/404 (lex #7 C7: nunca nome/telefone).
        await this.omSignals.write(cli, {
          versionId: ins.rows[0].id, editedFrom, encrypted: omEncrypted,
          plan: planItemIdsOf(columns),
        });
        await this.insertContacts(cli, ins.rows[0].id, cmd.patientId, cmd.version.contactRefs, cmd.version.careTeamIds);
        // Ordem fixa: o trigger do status recusa status + contato no MESMO campo, então os contatos entram ANTES.
        await this.statuses.insertStatuses(cli, ins.rows[0].id, cmd.patientId, statusPlan.rows);

        const sel = await cli.query<VersionRow>(`${SELECT_VERSION} WHERE v.id = $1`, [ins.rows[0].id]);
        // Outbox dos lembretes: só campo NOVAMENTE pendente abre ciclo; com ciclo aberto o campo entra nele (P6, Opção A).
        if (statusPlan.newlyPending.length > 0) {
          await this.reminders.openCycleIfNone(cli, {
            patientId: cmd.patientId,
            anchorVersionId: ins.rows[0].id,
            openedByUid: cmd.actorUid,
            country: sel.rows[0].country,
          });
        }
        return sel.rows[0];
      });
      return toVersion(row);
    } catch (err) {
      if (isServiceOfOtherPatient(err)) throw new ServiceNotOfPatientError();
      throw err;
    }
  }

  /**
   * `mode:'new'` (§9.6): o `service_code` é lido AQUI, na transação, filtrando por paciente (sem o filtro burlaria a posse que
   * o trigger 417 confere); os blocos nascem de `BuildDiagnosisPlans` sobre a cascata ligada ao client da transação.
   * As listas planas ficam `[]` e `segment` NULL (formato exclusivo, DD-7).
   */
  private async newSnapshot(cli: PoolClient, patientId: string, input: NewTherapeuticProjectVersionInput): Promise<SnapshotColumns> {
    const svc = await cli.query<{ service_code: string }>(
      'SELECT service_code FROM patient_contracted_services WHERE id = $1 AND patient_id = $2',
      [input.contractedServiceId, patientId],
    );
    if (svc.rows.length === 0) throw new ServiceNotOfPatientError();
    const build = new BuildDiagnosisPlans(new ResolveDiagnosisCategories(this.terminology), new PgTherapeuticCatalogCascade(cli));
    const diagnosisPlans = await build.execute(svc.rows[0].service_code, input.diagnosisPlans);
    return { specificObjectives: [], activities: [], segment: null, diagnosisPlans };
  }

  /**
   * Insere a ligação versão→contato UMA LINHA POR VEZ (não em lote): o erro do trigger (429) não
   * diz QUAL linha violou, e o contrato exige `{kind,id}` do contato específico no 422/404.
   */
  private async insertContacts(
    cli: PoolClient,
    versionId: string,
    patientId: string,
    contactRefs: ContactRef[],
    careTeamIds: string[],
  ): Promise<void> {
    const rows: { kind: 'RESPONSIBLE' | 'EXTERNAL' | 'COVERAGE' | 'CARE_TEAM'; id: string }[] = [
      ...contactRefs.map((r) => ({ kind: r.kind, id: r.id })),
      ...careTeamIds.map((id) => ({ kind: 'CARE_TEAM' as const, id })),
    ];
    for (const [sortOrder, row] of rows.entries()) {
      const column = CONTACT_COLUMN[row.kind];
      try {
        await cli.query(
          `INSERT INTO patient_therapeutic_project_contacts (version_id, patient_id, contact_kind, ${column}, sort_order)
           VALUES ($1, $2, $3, $4, $5)`,
          [versionId, patientId, row.kind, row.id, sortOrder],
        );
      } catch (err) {
        if (isContactInactiveViolation(err)) throw new ContactInactiveError(row.kind, row.id);
        if (isForeignKeyViolation(err)) throw new ContactNotFoundError(row.kind, row.id);
        throw err;
      }
    }
  }

  /** Anulação (lex C5): a única escrita depois do INSERT. `null` = versão inexistente ou já anulada. */
  async annul(patientId: string, versionId: string, actorUid: string, reason: string): Promise<TherapeuticProjectVersion | null> {
    const row = await withActorContext(this.pool, async (cli) => {
      const res = await cli.query<{ id: string }>(
        `UPDATE patient_therapeutic_projects
            SET annulled_at = NOW(), annulled_by = $3, annul_reason = $4
          WHERE patient_id = $1 AND id = $2 AND annulled_at IS NULL
          RETURNING id`,
        [patientId, versionId, actorUid, reason],
      );
      if (res.rows.length === 0) return null;
      // P5 (Gabriel, 08/10): anular a VIGENTE pode re-expor uma pendência. Se a nova vigente tem campo PENDING e não há
      // ciclo aberto, abre um — não deixar pendente sem ninguém ser lembrado (mesma regra da criação). A trava do
      // paciente é a mesma do `createVersion` (as duas escritas do ciclo se serializam).
      await cli.query('SELECT id FROM patients WHERE id = $1 FOR UPDATE', [patientId]);
      const all = await this.listForPatient(patientId, cli);
      const annulledNow = all.find((v) => v.id === versionId);
      const wasCurrent = !!annulledNow && all.every((v) => v.id === versionId || v.annulledAt !== null || v.createdAt < annulledNow.createdAt);
      const after = wasCurrent ? currentVersionOf(all) : null;
      if (after) {
        const rows = (await this.statuses.listByVersions([after.id], cli)).get(after.id) ?? [];
        if (rows.some((r) => r.status === 'PENDING')) {
          await this.reminders.openCycleIfNone(cli, { patientId, anchorVersionId: after.id, openedByUid: actorUid, country: after.country });
        }
      }
      const sel = await cli.query<VersionRow>(`${SELECT_VERSION} WHERE v.id = $1`, [versionId]);
      return sel.rows[0];
    });
    return row ? toVersion(row) : null;
  }
}
