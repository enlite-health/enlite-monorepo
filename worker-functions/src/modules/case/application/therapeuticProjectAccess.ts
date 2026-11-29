/**
 * therapeuticProjectAccess — o ÚNICO ponto que decide o que de uma versão do projeto terapêutico
 * um ator recebe (spec 017; lex 08/09 C7/C8; D286 "célula por DADO").
 *
 * Duas células, cumulativas:
 *   · `patient_therapeutic_project:read`  — a rota abre: versões, números, datas, autor, serviço,
 *                                            os catálogos escolhidos (objetivos, atividades — texto
 *                                            genérico de cuidado).
 *   · `patient_clinical:read`             — o que é TEXTO CLÍNICO ou diagnóstico: `clinicalContext`,
 *                                            `generalObjective`, `diagnoses`, `diagnosisPlans` (091, DD-9) e `pathologyTypes` (o
 *                                            tipo de patologia é o CAPÍTULO CID-11 derivado dos
 *                                            diagnósticos — `06` sozinho revela saúde mental, OP-18) e
 *                                            `segment` (segmento Ana Care congelado na versão, spec 030).
 *                                            Sem ela, esses seis saem `null` e o marcador
 *                                            `redacted.clinical = true` sai SEMPRE (constante).
 * Escrita (o corpo carrega texto clínico): `new` = `patient_therapeutic_project:create` + `patient_clinical:create`;
 * `edit` = `patient_therapeutic_project:create` (entra pela mesma rota) + `patient_clinical:update`. O
 * middleware exige a célula do projeto; a clínica é conferida aqui, com 403 nomeando a que faltou.
 * `patient_clinical` é recurso SPLIT: o painel de grupos grava `create`+`update`, nunca `write`
 * (`expandWriteCells`); o `write` legado (Acesso Master) segue valendo. `annul` não confere a clínica.
 *
 * `cells = null` é "o engine não decidiu" (D113): tudo passa, como a rota devolvia antes.
 */
import { objectivesLayoutFor } from '../domain/TherapeuticProject';
import type { ContactRef, TherapeuticCatalogSnapshotItem, TherapeuticProjectVersion } from '../domain/TherapeuticProject';
import type { OmSignalsView } from '../domain/TherapeuticOmSignals';
import { patientContainerCell, canReadPatientContainer } from './patientContainerAccess';

export const THERAPEUTIC_PROJECT_RESOURCE = 'patient_therapeutic_project';
export const PATIENT_CLINICAL_READ_CELL = patientContainerCell('clinical', 'read');
export const PATIENT_CLINICAL_WRITE_CELL = patientContainerCell('clinical', 'write');
export const PATIENT_CLINICAL_CREATE_CELL = patientContainerCell('clinical', 'create');
export const PATIENT_CLINICAL_UPDATE_CELL = patientContainerCell('clinical', 'update');
/** lex 08/09 (A1): o TIPO do serviço congelado na versão é dado do container `services` (D286: célula é por dado). */
export const PATIENT_SERVICES_READ_CELL = patientContainerCell('services', 'read');
/** lex-pr7 §alterado: célula de LEITURA da origem — quem não vê o container não pode SELECIONAR o contato. */
export const PATIENT_FAMILY_READ_CELL = patientContainerCell('family', 'read');
export const PATIENT_COVERAGE_READ_CELL = patientContainerCell('coverage', 'read');
export const PATIENT_CARE_TEAM_READ_CELL = patientContainerCell('careTeam', 'read');

/** spec 048: ver/escolher "No necesita" nos campos de contato (nasce só no Acesso Master). */
export const PT_WAIVE_CONTACT_CELL = `${THERAPEUTIC_PROJECT_RESOURCE}:waive_contact`;
/** spec 048: destinatário do aviso do 12º dia de contato pendente (consulta por célula, não por grupo). */
export const PT_INCOMPLETE_ALERT_CELL = `${THERAPEUTIC_PROJECT_RESOURCE}:incomplete_alert`;

/** `cells = null` = engine não decidiu (D113): passa, como o resto do módulo. */
export function canWaiveContact(cells: readonly string[] | null | undefined): boolean {
  if (cells === null || cells === undefined) return true;
  return cells.includes(PT_WAIVE_CONTACT_CELL);
}

const CLINICAL_FIELDS = ['clinicalContext', 'generalObjective', 'diagnoses', 'pathologyTypes', 'segment', 'diagnosisPlans'] as const;

export type ProjectedTherapeuticVersion = Omit<TherapeuticProjectVersion, 'clinicalContext' | 'generalObjective' | 'diagnoses' | 'pathologyTypes' | 'diagnosisPlans' | 'contractedServiceCode' | 'createdBy' | 'annulledBy'> & {
  clinicalContext: string | null;
  generalObjective: string | null;
  diagnoses: TherapeuticProjectVersion['diagnoses'] | null;
  /** Capítulos CID-11 derivados — dado clínico como os `diagnoses` de que vem. */
  pathologyTypes: TherapeuticProjectVersion['pathologyTypes'] | null;
  /** DD-9: a ligação diagnóstico→plano é dado clínico; `null` sem `patient_clinical:read` (a lista plana derivada, DD-8, continua). */
  diagnosisPlans: TherapeuticProjectVersion['diagnosisPlans'];
  /** `null` sem `patient_services:read` (lex A1) — e o marcador `redacted.services` é CONSTANTE, nunca "tem valor?". */
  contractedServiceCode: string | null;
  /**
   * Lista de sinais da OM (D842), texto clínico: só com `patient_clinical:read`. `null` = REDIGIDO (sem a célula; sempre junto de `redacted.clinical`);
   * `[]` = apurei, sem lista. Ausente = o chamador não carregou a lista (ex.: anulação).
   */
  omSignals?: readonly OmSignalsView[] | null;
  redacted?: { clinical?: true; services?: true };
};

/** Predicados nomeados do projeto — a régua é a de `patientContainerAccess` (um só lugar decide `null → tudo`, D113). */
export function canReadTherapeuticClinical(cells: readonly string[] | null | undefined): boolean {
  return canReadPatientContainer(cells, 'clinical');
}

/** Ação do projeto: `new` cria um projeto (célula `create`); `edit` é edição de versão (célula `update`). */
export type TherapeuticClinicalWriteAction = 'create' | 'update';

/** A célula clínica que a ação exige (a dividida — o `write` legado é aceito à parte). */
export function therapeuticClinicalWriteCell(action: TherapeuticClinicalWriteAction): string {
  return action === 'create' ? PATIENT_CLINICAL_CREATE_CELL : PATIENT_CLINICAL_UPDATE_CELL;
}

/** `null` = pode escrever; senão, a célula clínica que faltou (vai em `details.cell` do 403). */
export function missingTherapeuticClinicalWriteCell(
  cells: readonly string[] | null | undefined,
  action: TherapeuticClinicalWriteAction,
): string | null {
  if (cells === null || cells === undefined) return null;
  if (cells.includes(PATIENT_CLINICAL_WRITE_CELL)) return null;
  const needed = therapeuticClinicalWriteCell(action);
  return cells.includes(needed) ? null : needed;
}

export function canWriteTherapeuticClinical(
  cells: readonly string[] | null | undefined,
  action: TherapeuticClinicalWriteAction,
): boolean {
  return missingTherapeuticClinicalWriteCell(cells, action) === null;
}

export function canReadTherapeuticServices(cells: readonly string[] | null | undefined): boolean {
  return canReadPatientContainer(cells, 'services');
}

/**
 * A versão projetada pelas células do ator. Os uids (autor e quem anulou) NUNCA saem — só os
 * nomes resolvidos (molde da autoria das observações, lex 29/08 item 3).
 */
export function projectTherapeuticVersionForActor(
  version: TherapeuticProjectVersion,
  cells: readonly string[] | null | undefined,
  /** Listas decifradas que o chamador carregou (só com a célula clínica); `undefined` = não carregou. Sem a célula sai `null`, MESMO se vier preenchida. */
  omSignals?: readonly OmSignalsView[] | null,
): ProjectedTherapeuticVersion {
  // Nenhum uid de colaborador sai: nem o autor, nem quem anulou (só os nomes resolvidos).
  const { createdBy: _uid, annulledBy: _uidAnulou, ...row } = version;
  // DD-8: a lista plana sai SEMPRE (calculada antes da redação de `diagnosisPlans`); o formato antigo devolve a gravada.
  const clinica = canReadTherapeuticClinical(cells);
  const rest = {
    ...row,
    ...objectivesLayoutFor(row.objectivesLayout).project(row),
    ...(omSignals === undefined ? {} : { omSignals: clinica ? omSignals : null }),
  };
  const servicos = canReadTherapeuticServices(cells);
  if (clinica && servicos) return rest;
  const redacted: { clinical?: true; services?: true } = {};
  // Os SEIS campos clínicos zerados num literal só — `CLINICAL_FIELDS` é a lista que o teste confere
  // contra este literal, para campo novo não entrar em um lado e não no outro.
  const clinico = clinica
    ? {}
    : {
        clinicalContext: null,
        generalObjective: null,
        diagnoses: null,
        pathologyTypes: null,
        // spec 030 (lex C2): o segmento Ana Care da versão é dado clínico — mesma régua dos diagnósticos.
        segment: null,
        // 091 DD-9: a ligação diagnóstico→plano é clínica; a lista plana derivada (abaixo) continua visível.
        diagnosisPlans: null,
        // lex-pr7 C3(b)/D303: segmento (430) dentro de cada item de objetivo/atividade é dado
        // clínico — mesma régua de `pathologyTypes`. Só o segmento some; o item (id/label) fica.
        specificObjectives: redactSegmentOf(rest.specificObjectives),
        activities: redactSegmentOf(rest.activities),
      };
  if (!clinica) redacted.clinical = true;
  // lex A1 (08/09): o tipo do serviço é dado de `services` — mesma régua da ficha (`DETAIL_FIELDS.services`).
  const servico = servicos ? {} : { contractedServiceCode: null };
  if (!servicos) redacted.services = true;
  return { ...rest, ...clinico, ...servico, redacted };
}

/** Os campos que a projeção redige — exportado para o teste conferir a paridade com o literal acima. */
export const THERAPEUTIC_CLINICAL_FIELDS = CLINICAL_FIELDS;

/**
 * `segmentId`/`segmentLabel` zerados por item — nunca o item inteiro (id/label do objetivo ou
 * atividade continuam visíveis com só `patient_therapeutic_project:read`; só o segmento é clínico).
 */
function redactSegmentOf(items: readonly TherapeuticCatalogSnapshotItem[]): TherapeuticCatalogSnapshotItem[] {
  return items.map((item) => ({ ...item, segmentId: null, segmentLabel: null }));
}

/**
 * Célula de leitura da ORIGEM que falta para escrever os `contactRefs`/`careTeamIds` pedidos —
 * `null` = pode escrever todos (lex-pr7 §alterado: "quem não vê não seleciona"). `cells = null`
 * (engine não decidiu, D113) deixa passar, como o resto do módulo.
 */
export function missingContactOriginCell(
  refs: readonly ContactRef[],
  careTeamIds: readonly string[],
  cells: readonly string[] | null | undefined,
): string | null {
  if (cells === null || cells === undefined) return null;
  if (refs.some((r) => r.kind === 'RESPONSIBLE' || r.kind === 'EXTERNAL') && !cells.includes(PATIENT_FAMILY_READ_CELL)) {
    return PATIENT_FAMILY_READ_CELL;
  }
  if (refs.some((r) => r.kind === 'COVERAGE') && !cells.includes(PATIENT_COVERAGE_READ_CELL)) {
    return PATIENT_COVERAGE_READ_CELL;
  }
  if (careTeamIds.length > 0 && !cells.includes(PATIENT_CARE_TEAM_READ_CELL)) {
    return PATIENT_CARE_TEAM_READ_CELL;
  }
  return null;
}

/**
 * `patient_care_team:read` A MAIS quando o `COVERAGE` referenciado é um contato `DIRECT_PROFESSIONAL`
 * (contract `therapeutic-project.md:12`, lex C3 — mesma regra do support-network: sem a célula da
 * equipe, o ator nunca viu esse profissional e não pode selecioná-lo aqui). `kindOf` é injetado (o
 * repositório de contatos da cobertura) para esta função continuar PURA de I/O — só orquestra.
 * `cells = null` (D113) e a célula já presente pulam a consulta ao banco inteira.
 */
export async function missingCoverageDirectProfessionalCell(
  refs: readonly ContactRef[],
  cells: readonly string[] | null | undefined,
  kindOf: (id: string) => Promise<string | null>,
): Promise<string | null> {
  if (cells === null || cells === undefined) return null;
  if (cells.includes(PATIENT_CARE_TEAM_READ_CELL)) return null;
  const coverageIds = refs.filter((r) => r.kind === 'COVERAGE').map((r) => r.id);
  if (coverageIds.length === 0) return null;
  const kinds = await Promise.all(coverageIds.map((id) => kindOf(id)));
  return kinds.some((k) => k === 'DIRECT_PROFESSIONAL') ? PATIENT_CARE_TEAM_READ_CELL : null;
}

/** Container (`family`/`coverage`/`care_team`) de cada tipo de contato — para a trilha (lex C6/C9). */
export function containerOfContactKind(kind: 'RESPONSIBLE' | 'EXTERNAL' | 'COVERAGE' | 'CARE_TEAM'): 'family' | 'coverage' | 'care_team' {
  if (kind === 'COVERAGE') return 'coverage';
  if (kind === 'CARE_TEAM') return 'care_team';
  return 'family';
}

/**
 * O `action` da trilha (`resource_access_log`) — só nomes de container, nunca valor (lex C9/C13).
 * `contactContainersServed` (lex C6): os containers de contato EFETIVAMENTE resolvidos nesta
 * resposta (não redigidos) — computados pelo controller a partir dos contatos resolvidos, nunca
 * derivados só das células (uma versão sem `contactRefs` não "serve" `family` mesmo com a célula).
 */
export function therapeuticTrailAction(
  prefix: 'read_project' | 'write_project' | 'export_pdf',
  cells: readonly string[] | null | undefined,
  contactContainersServed: readonly string[] = [],
): string {
  const served = [
    'therapeuticProject',
    ...(canReadTherapeuticClinical(cells) ? ['clinical'] : []),
    ...(canReadTherapeuticServices(cells) ? ['services'] : []),
    ...Array.from(new Set(contactContainersServed)),
  ];
  return `${prefix}:${served.join('+')}`;
}
