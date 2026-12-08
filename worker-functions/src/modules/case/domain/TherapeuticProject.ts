/**
 * Projeto Terapêutico do paciente — o DOMÍNIO (spec 017, D299).
 *
 * Uma versão é imutável e se identifica por `major.minor`. As regras de numeração vivem aqui,
 * puras, para o repositório e o controller não as reinventarem:
 *   · "Novo"   → `nextMajor(versions)`  = max(major) + 1, minor 0 (1.0 se não há nenhuma);
 *   · "Editar" a versão M.m → `nextMinorOf(versions, M)` = M . max(minor de M) + 1.
 *     Editar a 1.0 com 1.1 já existente gera 1.2 (SUP-4 do plano), nunca colide.
 *
 * Os snapshots dos catálogos (`{ id, label }`) e do CID-11 (`{ uri, code, title }`) são o que a
 * versão guarda — renomear/desativar uma opção depois não reescreve o passado (lex C19).
 */
import { DiagnosisPlans, flattenDiagnosisPlans, type DiagnosisPlanInput, type DiagnosisPlanSnapshot } from './TherapeuticDiagnosisPlan';
import type { OmSignalsItemInput } from './TherapeuticOmSignals';

export interface TherapeuticDiagnosis {
  uri: string;
  /** Opcional: a projeção pública do CID-11 no painel esconde o código (REQ-21). */
  code?: string;
  title: string;
}

export interface CatalogSnapshotItem {
  id: string;
  label: string;
}

/**
 * Item de `specific-objectives`/`activities` no snapshot da versão, com o segmento (migration 430)
 * do momento do congelamento. `segmentId`/`segmentLabel` são dado CLÍNICO (lex-pr7 C3(b), D303:
 * mesma régua de `pathologyTypes`) — opcionais aqui só para os itens sem segmento ou para fixture
 * antiga sem o campo; a projeção (`therapeuticProjectAccess.ts`) é quem decide `null` por célula.
 */
export interface TherapeuticCatalogSnapshotItem extends CatalogSnapshotItem {
  segmentId?: string | null;
  segmentLabel?: string | null;
  /** Descrição do item (spec 061, migration 547) — ausente em versão antiga e em item sem descrição. */
  description?: string;
  /** Só atividade, e só na lista plana derivada do formato por diagnóstico (DD-8). */
  suggestedFrequency?: string | null;
}

/**
 * Só DOIS catálogos mantidos à mão. "Tipo de patología" NÃO é catálogo (Gabriel, 08/09: "vem do
 * CID-11, não tem motivo para um menu que adiciona isso"; D163/D164): é DERIVADO dos diagnósticos
 * CID-11 da versão — ver `pathologyTypes` abaixo. A tabela `pathology_types` da 415 fica
 * deprecada pela 418; a célula `catalog_pathology_types` sumiu do código e o sync a marca.
 */
/**
 * Catálogos mantidos à mão (spec 091): objetivos (por serviço) e atividades (por objetivo). O catálogo de
 * segmentos (430) foi descontinuado: não há kind, tabela nem célula para ele (a coluna `segment_id` fica
 * no banco só como legado, "não ler nem escrever").
 */
export type TherapeuticCatalogKind = 'specific-objectives' | 'activities';

export const THERAPEUTIC_CATALOG_KINDS: readonly TherapeuticCatalogKind[] = ['specific-objectives', 'activities'];

/**
 * Spec 061: só estes kinds têm a coluna `description` (migration 547) e ordem alfabética. O
 * catálogo extra da stage (motivos de saída, 492) NÃO — para eles a ordem manual, o campo Ordem e o SQL
 * sem `description` ficam como antes. Checagem POSITIVA: kind novo nasce sem descrição.
 */
export const CATALOG_KINDS_WITH_DESCRIPTION: readonly string[] = ['activities', 'specific-objectives'];
export const catalogHasDescription = (kind: string): boolean => CATALOG_KINDS_WITH_DESCRIPTION.includes(kind);

/** Tabela de cada catálogo (migrations 415/430). Fonte única — o repositório monta o SQL por aqui. */
export const THERAPEUTIC_CATALOG_TABLE: Readonly<Record<TherapeuticCatalogKind, string>> = {
  'specific-objectives': 'therapeutic_specific_objectives',
  activities: 'therapeutic_activities',
};

/** Recurso da célula ABAC de cada catálogo (D299.3: uma célula por catálogo, família admin.patients). */
export const THERAPEUTIC_CATALOG_RESOURCE: Readonly<Record<TherapeuticCatalogKind, string>> = {
  'specific-objectives': 'catalog_therapeutic_objectives',
  activities: 'catalog_therapeutic_activities',
};

/**
 * "Tipo de patología (segmento)" — DERIVADO, nunca escolhido. `id` é o código do capítulo CID-11
 * (ex.: `06`), `label` o título do capítulo em espanhol, resolvidos pela `TerminologyPort` no
 * momento do INSERT e congelados na versão (mesma régua de `patient_diagnoses.concept_group`,
 * spec 016). Capítulo, e não bloco, é a suspensão declarada da D164 (D261: bloco não tem código
 * nem está no catálogo local; `2026-08-05a#ABERTO-12` segue no Marcel). Máscara para o padrão do
 * Ana Care (`2026-08-26a#DEC-09`): sai no PDF, não é campo da tela.
 */
export type PathologySegment = CatalogSnapshotItem;

/** Modalidade do acompanhamento — Ana (gestão) 08/09: "presencial, on-line e híbrida" (D301). */
export const THERAPEUTIC_MODALITIES = ['IN_PERSON', 'ONLINE', 'HYBRID'] as const;
export type TherapeuticModality = (typeof THERAPEUTIC_MODALITIES)[number];

export interface TherapeuticProjectVersion {
  id: string;
  patientId: string;
  major: number;
  minor: number;
  /** `V.M.m`, o rótulo que a tela e o PDF mostram. */
  version: string;
  editedFromVersionId: string | null;
  contractedServiceId: string;
  /** `service_code` CONGELADO na versão (417, trigger): decide as seções fixas do PDF sem depender de célula nem do serviço vivo. */
  contractedServiceCode: string;
  /** `null` só em versão anterior à migration 417 (imutável: não se retroalimenta). */
  modality: TherapeuticModality | null;
  diagnoses: TherapeuticDiagnosis[];
  clinicalContext: string;
  generalObjective: string;
  specificObjectives: TherapeuticCatalogSnapshotItem[];
  activities: TherapeuticCatalogSnapshotItem[];
  /** Derivado dos `diagnoses` (capítulos CID-11 distintos, ordenados por código). Ver `PathologySegment`. */
  pathologyTypes: PathologySegment[];
  /**
   * Segmento Ana Care congelado na versão (migration 496, spec 030) — `{id,label}` resolvido no
   * servidor a partir do catálogo ATIVO. `null` só em versão anterior à 496 (imutável). Dado CLÍNICO:
   * a projeção (`therapeuticProjectAccess.ts`) devolve `null` sem `patient_clinical:read`.
   */
  segment: CatalogSnapshotItem | null;
  /** Blocos por diagnóstico (091, §9.6); `null` no formato plano (versão antiga). Dado CLÍNICO: a projeção devolve `null` sem `patient_clinical:read` (DD-9). */
  diagnosisPlans: readonly DiagnosisPlanSnapshot[] | null;
  /** Derivado de `diagnosis_plans IS NULL` (DD-8); presente mesmo redigido — o PDF e a tela decidem o desenho SÓ por ele (DD-21). */
  objectivesLayout: ObjectivesLayoutName;
  startDate: string;
  endDate: string;
  annulledAt: string | null;
  annulledBy: string | null;
  /** Nome de quem anulou (`users.display_name`), resolvido na leitura — o uid nunca sai da API. */
  annulledByName: string | null;
  annulReason: string | null;
  createdBy: string;
  /** Nome do autor (`users.display_name`), resolvido na leitura — "Proyecto elaborado por". */
  createdByName: string | null;
  createdAt: string;
  country: string;
}

export type ObjectivesLayoutName = 'flat' | 'byDiagnosis';

/** O que a Strategy lê da versão para derivar a lista plana. */
export interface ObjectivesLayoutSource {
  readonly specificObjectives: readonly TherapeuticCatalogSnapshotItem[];
  readonly activities: readonly TherapeuticCatalogSnapshotItem[];
  readonly diagnosisPlans: readonly DiagnosisPlanSnapshot[] | null;
}

export interface DerivedObjectives {
  specificObjectives: TherapeuticCatalogSnapshotItem[];
  activities: TherapeuticCatalogSnapshotItem[];
}

/** Corpo de objetivos de uma EDIÇÃO: ou o formato plano (ids) ou o por diagnóstico (blocos) — nunca os dois (§9.4). */
export interface VersionObjectivesBody {
  readonly specificObjectiveIds?: readonly string[];
  readonly activityIds?: readonly string[];
  readonly diagnosisPlans?: readonly DiagnosisPlanInput[];
  /**
   * Lista de sinais da OM (D842, DC-19). MICRO: NÃO entra em `macroChanged` — editável numa minor. Ausente = herdar da origem
   * (só `edit`; em `new` = nenhuma); presente = exatamente esse conjunto (`labels: []` = item sem lista).
   */
  readonly omSignals?: readonly OmSignalsItemInput[];
}

/** O que a edição compara com a origem: a forma-base MACRO + o corpo de objetivos do formato. */
export interface EditMacroCandidate extends VersionObjectivesBody {
  readonly contractedServiceId: string;
  readonly diagnoses: readonly { uri: string }[];
  readonly clinicalContext: string;
  readonly generalObjective: string;
}

/** Colunas de snapshot que a versão grava; a edição as COPIA da origem (DD-6), sem reler o catálogo. */
export interface SnapshotColumns {
  readonly specificObjectives: readonly TherapeuticCatalogSnapshotItem[];
  readonly activities: readonly TherapeuticCatalogSnapshotItem[];
  readonly segment: CatalogSnapshotItem | null;
  readonly diagnosisPlans: readonly DiagnosisPlanSnapshot[] | null;
}

/** 422 `ptp_format_mismatch`: o corpo da edição não tem o formato da versão de origem (sem ecoar nada do corpo). */
export class PlanFormatMismatchError extends Error {
  readonly code = 'ptp_format_mismatch';
  constructor() {
    super('ptp_format_mismatch');
  }
}

/**
 * Formato da versão (091, DD-6/DD-8) — Strategy: uma classe por formato.
 * `project(row)` devolve a lista plana que a leitura sempre expõe; `assertAccepts` recusa corpo de outro formato;
 * `macroChanged` compara o MACRO do formato; `copyFromOrigin` entrega o snapshot que a edição copia.
 */
export interface ObjectivesLayout {
  readonly name: ObjectivesLayoutName;
  project(row: ObjectivesLayoutSource): DerivedObjectives;
  assertAccepts(body: VersionObjectivesBody): void;
  macroChanged(origin: TherapeuticProjectVersion, candidate: EditMacroCandidate): TherapeuticMacroField[];
  copyFromOrigin(origin: TherapeuticProjectVersion): SnapshotColumns;
}

const baseOf = (origin: TherapeuticProjectVersion): CurrentMacroSnapshot => ({
  contractedServiceId: origin.contractedServiceId,
  diagnosisUris: origin.diagnoses.map((d) => d.uri),
  clinicalContext: origin.clinicalContext,
  generalObjective: origin.generalObjective,
});

/** Formato antigo: a lista plana é a gravada, devolvida como está. */
export class FlatLayout implements ObjectivesLayout {
  readonly name = 'flat' as const;
  project(row: ObjectivesLayoutSource): DerivedObjectives {
    return { specificObjectives: [...row.specificObjectives], activities: [...row.activities] };
  }
  assertAccepts(body: VersionObjectivesBody): void {
    if (body.specificObjectiveIds === undefined || body.activityIds === undefined || body.diagnosisPlans !== undefined) {
      throw new PlanFormatMismatchError();
    }
  }
  macroChanged(origin: TherapeuticProjectVersion, candidate: EditMacroCandidate): TherapeuticMacroField[] {
    return macroFieldsChanged(
      { ...baseOf(origin), specificObjectiveIds: origin.specificObjectives.map((o) => o.id), activityIds: origin.activities.map((a) => a.id) },
      { ...candidate, specificObjectiveIds: candidate.specificObjectiveIds, activityIds: candidate.activityIds },
    );
  }
  copyFromOrigin(origin: TherapeuticProjectVersion): SnapshotColumns {
    return { specificObjectives: origin.specificObjectives, activities: origin.activities, segment: origin.segment, diagnosisPlans: null };
  }
}

/** Formato novo: a lista plana é a união dos blocos (domínio `flattenDiagnosisPlans`), nunca gravada. */
export class ByDiagnosisLayout implements ObjectivesLayout {
  readonly name = 'byDiagnosis' as const;
  project(row: ObjectivesLayoutSource): DerivedObjectives {
    const flat = flattenDiagnosisPlans(row.diagnosisPlans ?? []);
    const item = <T extends { id: string; label: string; description: string | null }>({ description, ...rest }: T) => ({
      ...rest,
      ...(description === null ? {} : { description }),
    });
    return { specificObjectives: flat.specificObjectives.map(item), activities: flat.activities.map(item) };
  }
  assertAccepts(body: VersionObjectivesBody): void {
    if (body.diagnosisPlans === undefined || body.specificObjectiveIds !== undefined || body.activityIds !== undefined) {
      throw new PlanFormatMismatchError();
    }
  }
  macroChanged(origin: TherapeuticProjectVersion, candidate: EditMacroCandidate): TherapeuticMacroField[] {
    const changed = macroFieldsChanged(baseOf(origin), candidate);
    const same = new DiagnosisPlans(origin.diagnosisPlans ?? []).sameSelectionAs(this.asSnapshots(candidate.diagnosisPlans ?? []));
    return same ? changed : [...changed, 'diagnosisPlans'];
  }
  copyFromOrigin(origin: TherapeuticProjectVersion): SnapshotColumns {
    return { specificObjectives: [], activities: [], segment: origin.segment, diagnosisPlans: origin.diagnosisPlans };
  }
  /** O corpo traz só ids; a comparação MACRO olha ids por bloco, então o corpo vira "snapshot só de ids". */
  private asSnapshots(inputs: readonly DiagnosisPlanInput[]): DiagnosisPlans {
    const ref = (id: string) => ({ id, label: '', description: null });
    return new DiagnosisPlans(
      inputs.map((i) => ({
        diagnosisUri: i.diagnosisUri,
        categoryCode: null,
        objectives: i.specificObjectiveIds.map(ref),
        activities: i.activityIds.map((id) => ({ ...ref(id), suggestedFrequency: null })),
      })),
    );
  }
}

const LAYOUT_OF: Readonly<Record<ObjectivesLayoutName, ObjectivesLayout>> = {
  flat: new FlatLayout(),
  byDiagnosis: new ByDiagnosisLayout(),
};

/** Fábrica por tabela: a escolha do formato acontece UMA vez, por `objectivesLayout` (nunca `if (row.diagnosis_plans)`). */
export function objectivesLayoutFor(name: ObjectivesLayoutName): ObjectivesLayout {
  return LAYOUT_OF[name];
}

/** `objectivesLayout` derivado de `diagnosis_plans IS NULL` (DD-8): o único lugar que olha a coluna. */
export const layoutNameOf = (diagnosisPlans: unknown | null | undefined): ObjectivesLayoutName =>
  diagnosisPlans == null ? 'flat' : 'byDiagnosis';

export const versionLabel = (major: number, minor: number): string => `V.${major}.${minor}`;

/**
 * Contato por SELEÇÃO (PR-7, migration 429, lex #7 C1-C6) — só ids, nunca nome/telefone. `CARE_TEAM`
 * fica de fora (é `careTeamIds: string[]` no corpo, sem o wrapper `{kind,id}` — molde do contrato).
 */
export const CONTACT_REF_KINDS = ['RESPONSIBLE', 'EXTERNAL', 'COVERAGE'] as const;
export type ContactRefKind = (typeof CONTACT_REF_KINDS)[number];
export interface ContactRef {
  kind: ContactRefKind;
  id: string;
}

export type ResolvedTherapeuticContactKind = ContactRefKind | 'CARE_TEAM';

/**
 * O que a LEITURA devolve por contato (lex #7 C5, regra única): resolvido (célula de origem +
 * contato ativo) | inativo (sem célula nenhuma resolve nome/telefone de linha inativa) | redigido
 * (sem a célula de origem). Nunca as três formas ao mesmo tempo — o `kind`+`id` sempre saem.
 */
export type ResolvedTherapeuticContact =
  | { kind: ResolvedTherapeuticContactKind; id: string; name: string; phone: string | null; relation?: string; specialty?: string }
  | { kind: ResolvedTherapeuticContactKind; id: string; inactive: true }
  | { kind: ResolvedTherapeuticContactKind; id: string; redacted: true };

/**
 * ADR-4 / D328 — campo MACRO só muda quando o operador cria uma versão NOVA (`mode:'new'`);
 * `mode:'edit'` recusa alteração de MACRO com 422 `ptp_macro_locked`. `modality` é MICRO
 * (D328/SUP-24: trocar presencial↔online é edição, não pede projeto novo — fecha o que o
 * plano deixava em aberto). `contactRefs`/`careTeamIds` também são MICRO: são só ids, e trocar a
 * seleção de contato não é reescrever o conteúdo clínico da versão.
 */
export const THERAPEUTIC_FIELD_CLASS = {
  MACRO: ['contractedServiceId', 'diagnoses', 'clinicalContext', 'generalObjective', 'specificObjectiveIds', 'activityIds', 'diagnosisPlans'] as const,
  MICRO: ['startDate', 'endDate', 'modality', 'contactRefs', 'careTeamIds'] as const,
} as const;

export type TherapeuticMacroField = (typeof THERAPEUTIC_FIELD_CLASS.MACRO)[number];

/** Compara ids/uris de um array sem depender de ordem (o cliente pode reenviar a mesma seleção reordenada). */
function sameIdSet(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const sa = [...a].sort();
  const sb = [...b].sort();
  return sa.every((v, i) => v === sb[i]);
}

/** O que a versão de ORIGEM tem, na forma comparável com o corpo do PATCH (ids, não snapshots). */
export interface CurrentMacroSnapshot {
  contractedServiceId: string;
  diagnosisUris: readonly string[];
  clinicalContext: string;
  generalObjective: string;
  /** Só o formato plano tem ids; no por diagnóstico a comparação é bloco a bloco (`ByDiagnosisLayout`). */
  specificObjectiveIds?: readonly string[];
  activityIds?: readonly string[];
}

export interface CandidateMacroInput {
  contractedServiceId: string;
  diagnoses: readonly { uri: string }[];
  clinicalContext: string;
  generalObjective: string;
  specificObjectiveIds?: readonly string[];
  activityIds?: readonly string[];
}

/**
 * Os campos MACRO que MUDARIAM se `candidate` fosse gravado sobre `current` — vazio = pode editar.
 * Usado SÓ em `mode:'edit'` (lex-pr7 contract §alterado); `mode:'new'` nunca chama isto (major
 * nova começa do zero, D328 item 1).
 */
export function macroFieldsChanged(current: CurrentMacroSnapshot, candidate: CandidateMacroInput): TherapeuticMacroField[] {
  const changed: TherapeuticMacroField[] = [];
  if (current.contractedServiceId !== candidate.contractedServiceId) changed.push('contractedServiceId');
  if (!sameIdSet(current.diagnosisUris, candidate.diagnoses.map((d) => d.uri))) changed.push('diagnoses');
  if (current.clinicalContext !== candidate.clinicalContext) changed.push('clinicalContext');
  if (current.generalObjective !== candidate.generalObjective) changed.push('generalObjective');
  if (!sameIdSet(current.specificObjectiveIds ?? [], candidate.specificObjectiveIds ?? [])) changed.push('specificObjectiveIds');
  if (!sameIdSet(current.activityIds ?? [], candidate.activityIds ?? [])) changed.push('activityIds');
  return changed;
}

/**
 * A versão VIGENTE entre as não-anuladas: `created_at` mais recente (D328 — "vigente = created_at
 * mais recente"). `null` se todas estiverem anuladas ou a lista vier vazia. Major mais alta nem
 * sempre é a vigente por minor mais alta: "Novo" pode nascer depois de uma edição de major antiga
 * só na teoria (o fluxo real não permite, mas a regra é por DATA, não por número).
 */
export function currentVersionOf<T extends { id: string; createdAt: string; annulledAt: string | null }>(
  existing: readonly T[],
): T | null {
  const alive = existing.filter((v) => v.annulledAt === null);
  if (alive.length === 0) return null;
  return sortByCreatedDesc(alive)[0];
}

type VersionNumber = Pick<TherapeuticProjectVersion, 'major' | 'minor'>;

/** A major seguinte para "Novo": 1 quando o paciente ainda não tem projeto. */
export function nextMajor(existing: readonly VersionNumber[]): VersionNumber {
  const max = existing.reduce((acc, v) => (v.major > acc ? v.major : acc), 0);
  return { major: max + 1, minor: 0 };
}

/** A minor seguinte de UMA major para "Editar" — depois da maior minor já existente dessa major. */
export function nextMinorOf(existing: readonly VersionNumber[], major: number): VersionNumber {
  const max = existing
    .filter((v) => v.major === major)
    .reduce((acc, v) => (v.minor > acc ? v.minor : acc), -1);
  return { major, minor: max + 1 };
}

/** Ordem da lista na ficha (Gabriel, 08/09): data de criação, mais recente primeiro. */
export function sortByCreatedDesc<T extends { createdAt: string }>(versions: readonly T[]): T[] {
  return [...versions].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}
