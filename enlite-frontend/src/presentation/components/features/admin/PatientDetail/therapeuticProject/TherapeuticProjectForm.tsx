/**
 * TherapeuticProjectForm — o formulário de UMA versão do projeto terapêutico (spec 017, Figma
 * `6017:14962`): serviço contratado (o operador escolhe — Gabriel 4a), CID-11 (só CID, combobox
 * existente, REQ-21: código invisível), síntese clínica, objetivo geral (texto livre — Obs3), os 3
 * multi-selects do catálogo, prazo. Sem `major`/`minor`: a numeração é do servidor.
 *
 * 091 (§9.8, DF-6): em "Nuevo" o plano é uma cascata Paso 1 serviço → Paso 2 diagnósticos → um
 * `TherapeuticProjectDiagnosisBlock` por diagnóstico (objetivos → atividades); a regra mora em
 * `TherapeuticCascade` (via `useTherapeuticCascade`). Em "Editar" o formato é o da origem, escolhido SÓ por
 * `objectivesLayout` (DD-21) numa tabela (Strategy): `flat` = listas de hoje, `byDiagnosis` = blocos só leitura.
 * O segmento saiu do form.
 *
 * PR-7 (task 7.7, D328/ADR-4): editando a VIGENTE (`from !== null`), os campos MACRO de
 * `fieldClass.macro` (dono único: `THERAPEUTIC_FIELD_CLASS` no backend) renderizam como TEXTO, nunca
 * como input desabilitado — a lista de QUAIS campos é MACRO vem da API, não é copiada aqui.
 * Contatos/equipe (MICRO) são sempre editáveis, escolhidos das listas já filtradas por ATIVO que a
 * ficha do paciente carrega (D286: nada aqui refaz esse filtro).
 *
 * Rótulo "ICHOM" não existe (D299.2). `data-clarity-mask` nos textos clínicos (lex C6).
 */
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { X } from 'lucide-react';
import type {
  PatientContractedServiceDetail,
  PatientCoverageEmergencyContact,
  PatientDiagnosisDetail,
  PatientExternalContactDetail,
  PatientProfessionalDetail,
  PatientResponsibleDetail,
} from '@domain/entities/PatientDetail';
import {
  THERAPEUTIC_MODALITIES,
  THERAPEUTIC_TEXT_MAX,
  type ContactRef,
  type ContactStatusEntry,
  type ContactStatusKind,
  type ContactStatusMap,
  type ContactStatusValue,
  type DiagnosisPlanInput,
  type CascadeAnswerKind,
  type ObjectivesLayoutName,
  type OmItemKind,
  type ResolvedTherapeuticContactKind,
  type TherapeuticDiagnosis,
  type TherapeuticFieldClass,
  type TherapeuticModality,
  type TherapeuticProjectVersion,
  type TherapeuticProjectVersionBody,
} from '@domain/entities/TherapeuticProject';
import type { TherapeuticCatalogs } from '@hooks/admin/useTherapeuticProjects';
import { useTherapeuticCascade } from '@hooks/admin/useTherapeuticCascade';
import type { TherapeuticCatalogGateway } from '@domain/repositories/TherapeuticCatalogGateway';
import { FormField } from '@presentation/components/molecules/FormField';
import { Combobox } from '@presentation/components/atoms/Combobox';
import { TherapeuticProjectContactField } from './TherapeuticProjectContactField';
import { Input } from '@presentation/components/atoms/Input';
import { Text } from '@presentation/components/atoms/Text';
import { Button } from '@presentation/components/atoms/Button';
import { ClinicalTextareaField } from '../edit/ClinicalTextareaField';
import { IcdSearchCombobox } from '../edit/IcdSearchCombobox';
import { TherapeuticProjectDiagnosisBlock, TherapeuticProjectDiagnosisBlockReadOnly } from './TherapeuticProjectDiagnosisBlock';
import { sortAlphabeticallyEs } from './alphabeticalOrder';
import { keptCareTeamIds, keptIdsOfKind, removedInactiveByKind } from './contactSelection';
import { todayInOperationZone } from '@presentation/utils/dateTimeFormat';
import { omItemKey, omSignalsBlocked, omSignalsPayload, omSignalsStateOf, selectedItemKeys, type OmSignalsState } from './omSignals';

interface Props {
  services: PatientContractedServiceDetail[];
  /** `true` sem `patient_services:read` (D113): `services` chega `[]` por REDAÇÃO, não porque o
   * paciente não tem serviço. Sem isto o form não tem como distinguir as duas coisas — `[]` sozinho
   * apagaria a diferença (achado do gate, conserto 14/09). */
  servicesRedacted?: boolean;
  /** Diagnósticos do cadastro — pré-preenchem o CID numa versão NOVA. */
  patientDiagnoses: PatientDiagnosisDetail[];
  catalogs: TherapeuticCatalogs;
  /** Lista MACRO×MICRO da API (task 7.7) — dono único é o backend; aqui só se lê. */
  fieldClass: TherapeuticFieldClass;
  /** As 4 listas de onde se escolhe contato/equipe — já chegam ATIVAS-apenas (D286, servidor filtra). */
  responsibles: PatientResponsibleDetail[];
  externalContacts: PatientExternalContactDetail[];
  coverageEmergencyContacts: PatientCoverageEmergencyContact[];
  professionals: PatientProfessionalDetail[];
  /** Versão de origem ("Editar") — os campos nascem dela. `null` = "Novo". */
  from: TherapeuticProjectVersion | null;
  /** spec 048: estado dos campos de contato que a versão nova HERDA — o da origem no "Editar", o da vigente no "Nuevo" (só o estado, nunca os contatos). */
  initialContactStatus: ContactStatusEntry[];
  saving: boolean;
  saveError: string | null;
  /** 422 de bloco (DD-21): a frase aparece NO bloco do `diagnosisIndex` (a posição em `toRequestBody`). */
  saveBlockError?: { diagnosisIndex: number; message: string } | null;
  onSubmit: (body: TherapeuticProjectVersionBody) => void;
  onCancel: () => void;
  onDirty: () => void;
  /** Porta da cascata (091); o default é a infraestrutura. Testes injetam um fake da porta. */
  catalogGateway?: TherapeuticCatalogGateway;
}

// Dia civil de -03 (Buenos Aires), não o dia UTC: depois das 21h o `toISOString()` já devolvia amanhã.
const today = (): string => todayInOperationZone();

export function TherapeuticProjectForm({
  services,
  servicesRedacted = false,
  patientDiagnoses,
  catalogs,
  fieldClass,
  responsibles,
  externalContacts,
  coverageEmergencyContacts,
  professionals,
  from,
  initialContactStatus,
  saving,
  saveError,
  saveBlockError = null,
  onSubmit,
  onCancel,
  onDirty,
  catalogGateway,
}: Props): JSX.Element {
  const { t } = useTranslation();
  const tc = (k: string, o?: Record<string, unknown>) => t(`admin.patients.detail.therapeuticProjectCard.${k}`, o ?? {});
  const tf = (k: string, o?: Record<string, unknown>) => t(`admin.patients.detail.therapeuticProjectForm.${k}`, o ?? {});
  /** Textos da cascata 091 (§9.8): vivem sob `therapeuticProjectForm.` na raiz do i18n. */
  const tt = (k: string, o?: Record<string, unknown>) => t(`therapeuticProjectForm.${k}`, o ?? {});

  // D328/ADR-4: só em `mode:'edit'` (from !== null) os campos MACRO travam; "Novo" (from === null)
  // nunca trava nada. `fieldClass.macro` é a lista da API — nenhum nome de campo hardcoded aqui.
  const isEditing = from !== null;
  const isMacroLocked = (field: string): boolean => isEditing && fieldClass.macro.includes(field);

  const activeServices = services.filter((s) => s.active);
  const [contractedServiceId, setContractedServiceId] = useState(from?.contractedServiceId ?? activeServices[0]?.id ?? '');
  // D301 (Ana 08/09): modalidade obrigatória na versão nova; versão anterior à 417 chega `null` — o humano escolhe.
  const [modality, setModality] = useState<TherapeuticModality | ''>(from?.modality ?? '');
  const [diagnoses, setDiagnoses] = useState<TherapeuticDiagnosis[]>(
    from?.diagnoses ?? patientDiagnoses.filter((d) => d.active).map((d) => ({ uri: d.uri, title: d.title })),
  );
  const [clinicalContext, setClinicalContext] = useState(from?.clinicalContext ?? '');
  const [generalObjective, setGeneralObjective] = useState(from?.generalObjective ?? '');
  // Só o "Editar" de versão `flat` usa estas duas listas; o "Nuevo" escolhe pela cascata (DD-13: nasce vazio).
  const [specificObjectiveIds, setSpecificObjectiveIds] = useState<string[]>(from?.specificObjectives.map((o) => o.id) ?? []);
  const [activityIds, setActivityIds] = useState<string[]>(from?.activities.map((a) => a.id) ?? []);
  const [startDate, setStartDate] = useState(from?.startDate ?? today());
  const [endDate, setEndDate] = useState(from?.endDate ?? '');
  // MICRO (PR-7): contato por seleção, sempre editável — "Nuevo" começa em branco. Editando a
  // vigente, contato já INATIVO na origem fica de fora (`keptIdsOfKind`/`keptCareTeamIds`, decisão
  // do Gabriel 14/09) — o aviso abaixo (`tp-form-contact-removed`) lista quantos/quais kinds saíram.
  const [responsibleIds, setResponsibleIds] = useState<string[]>(keptIdsOfKind(from, from?.contactRefs, 'RESPONSIBLE'));
  const [externalIds, setExternalIds] = useState<string[]>(keptIdsOfKind(from, from?.contactRefs, 'EXTERNAL'));
  const [coverageIds, setCoverageIds] = useState<string[]>(keptIdsOfKind(from, from?.contactRefs, 'COVERAGE'));
  const [careTeamIds, setCareTeamIds] = useState<string[]>(keptCareTeamIds(from));
  const removedInactiveContacts = removedInactiveByKind(from);
  // spec 048: "Todavía no hay registro" / "No necesita" por campo. O contato inativo que saiu da seleção NÃO vira estado.
  const [contactStatus, setContactStatus] = useState<ContactStatusMap>(
    Object.fromEntries(initialContactStatus.map((e) => [e.kind, e.status])) as ContactStatusMap,
  );
  const inheritedDeadlineOf = (kind: ContactStatusKind): string | null =>
    initialContactStatus.find((e) => e.kind === kind && e.status === 'PENDING')?.deadlineDate ?? null;
  const setStatusOf = (kind: ContactStatusKind) => (v: ContactStatusValue | null): void => {
    const { [kind]: _old, ...rest } = contactStatus;
    touch(setContactStatus)(v === null ? rest : { ...rest, [kind]: v });
  };

  const touch = <T,>(setter: (v: T) => void) => (v: T) => { setter(v); onDirty(); };

  // DD-21: o formato vem SÓ de `objectivesLayout`; "Nuevo" é sempre por diagnóstico.
  const layout: ObjectivesLayoutName = from?.objectivesLayout ?? 'byDiagnosis';
  // Serviço da cascata = código do serviço escolhido (T401 a). `services` redigido = [] → sem código → não chama.
  const serviceCode = isEditing ? null : services.find((s) => s.id === contractedServiceId)?.serviceCode ?? null;
  const cascadeApi = useTherapeuticCascade(serviceCode, isEditing ? [] : diagnoses.map((d) => d.uri), catalogGateway);
  const { cascade } = cascadeApi;
  // D842: lista de sinais da OM. Em "Editar" o front precisa saber QUAIS itens do plano congelado são OM (o snapshot não grava a escala): lê `answerKind`
  // da cascata do servidor, só para isso. Sem `patient_services:read` o serviço não é conhecido → sem cascata → sem campo (a lista da origem é HERDADA).
  const editServiceCode = isEditing && layout === 'byDiagnosis' ? services.find((s) => s.id === contractedServiceId)?.serviceCode ?? null : null;
  const omCascade = useTherapeuticCascade(editServiceCode, editServiceCode ? (from?.diagnoses ?? []).map((d) => d.uri) : [], catalogGateway);
  const [omState, setOmState] = useState<OmSignalsState>(() => omSignalsStateOf(from?.omSignals));
  const [omTouched, setOmTouched] = useState(false);
  const setOmRows = (itemKind: OmItemKind, itemId: string, rows: readonly string[]): void => {
    setOmState((cur) => ({ ...cur, [omItemKey(itemKind, itemId)]: rows }));
    setOmTouched(true);
    onDirty();
  };
  /** `answerKind` de um item do plano congelado (só "Editar"): do catálogo vivo; item que saiu do catálogo ativo → `undefined` (sem campo). */
  const answerKindOfFrozen = (itemKind: OmItemKind, itemId: string): CascadeAnswerKind | null | undefined => {
    const objectives = omCascade.blocks.flatMap((b) => b.objectives);
    const items: Array<{ id: string; answerKind?: CascadeAnswerKind | null }> = itemKind === 'objective' ? objectives : objectives.flatMap((o) => o.activities);
    return items.find((i) => i.id === itemId)?.answerKind;
  };
  const [touchedBlocks, setTouchedBlocks] = useState<readonly string[]>([]);
  const touchBlock = (uri: string): void => setTouchedBlocks((cur) => (cur.includes(uri) ? cur : [...cur, uri]));
  const originPlans: DiagnosisPlanInput[] = (from?.diagnosisPlans ?? []).map((p) => ({
    diagnosisUri: p.diagnosisUri,
    specificObjectiveIds: p.objectives.map((o) => o.id),
    activityIds: p.activities.map((a) => a.id),
  }));
  const diagnosisTitleOf = (uri: string): string => diagnoses.find((d) => d.uri === uri)?.title ?? '';

  // Strategy por formato (DD-21): erro de plano, campos do corpo e painel. Sem `if (diagnosisPlans)`.
  const planErrors: Record<ObjectivesLayoutName, () => string[]> = {
    flat: () => [...(specificObjectiveIds.length === 0 ? ['specificObjectives'] : []), ...(activityIds.length === 0 ? ['activities'] : [])],
    byDiagnosis: () => (isEditing || cascadeApi.canSubmit ? [] : ['plan']),
  };
  const planFields: Record<ObjectivesLayoutName, () => { specificObjectiveIds: string[]; activityIds: string[] } | { diagnosisPlans: DiagnosisPlanInput[] }> = {
    flat: () => ({ specificObjectiveIds, activityIds }),
    byDiagnosis: () => ({ diagnosisPlans: isEditing ? originPlans : cascadeApi.toRequestBody() }),
  };

  const clinicalRedacted = from?.redacted?.clinical === true;
  const planForBody = planFields[layout]();
  const selectedItems = selectedItemKeys('diagnosisPlans' in planForBody ? planForBody.diagnosisPlans : []);
  /** Paso 2 só habilita com o Paso 1 (DF-6); em "Editar" o serviço é MACRO e a cascata não roda. */
  const diagnosesBlocked = !isEditing && !cascade.canChooseDiagnoses();
  const errors: string[] = [];
  if (!contractedServiceId) errors.push('service');
  if (!modality) errors.push('modality');
  if (diagnoses.length === 0) errors.push('diagnoses');
  if (clinicalContext.trim().length === 0) errors.push('clinicalContext');
  if (generalObjective.trim().length === 0) errors.push('generalObjective');
  errors.push(...planErrors[layout]());
  if (!startDate || !endDate || endDate < startDate) errors.push('dates');
  if (omSignalsBlocked(omState, selectedItems)) errors.push('omSignals');
  const canSave = errors.length === 0 && !saving && !clinicalRedacted;

  const addDiagnosis = (c: { uri: string; title: string }): void => {
    if (diagnoses.some((d) => d.uri === c.uri)) return;
    touch(setDiagnoses)([...diagnoses, { uri: c.uri, title: c.title }]);
  };

  /** Escolhidos da versão antiga (já desativados no catálogo) continuam visíveis como opção. Atividades A–Z (spec 060). */
  const optionsOf = (kind: 'specific-objectives' | 'activities', chosen: { id: string; label: string }[] | undefined) => {
    const live = catalogs[kind];
    const merged = [...live, ...(chosen ?? []).filter((c) => !live.some((i) => i.id === c.id))];
    return (kind === 'activities' ? sortAlphabeticallyEs(merged) : merged).map((i) => ({ value: i.id, label: i.label }));
  };

  const contactOptionsOf = (items: { id: string; label: string }[]) => items.map((i) => ({ value: i.id, label: i.label }));
  /**
   * Serviço travado (MACRO): busca em TODOS os serviços, não só ativos — a versão antiga pode ter
   * sido feita com um serviço já desativado. Sem a célula de serviços (`servicesRedacted`), `services`
   * chega `[]` por REDAÇÃO (D113) — o `id` cru (`contractedServiceId`, que veio de `from` e nunca se
   * perde) NÃO pode aparecer como se fosse o rótulo: isso vazaria o UUID interno em vez de dizer que
   * falta permissão. Achado do gate 14/09 — antes disto o texto era o `contractedServiceId` cru.
   * Quando a célula existe de verdade e o serviço não é encontrado (removido/de outro paciente), o
   * id cru continua sendo o fallback (comportamento anterior, sem mudança).
   */
  const lockedServiceLabel = (): string => {
    const svc = services.find((s) => s.id === contractedServiceId);
    if (svc) return t(`admin.patients.detail.contractedServicesCard.serviceTypes.${svc.serviceCode}`, svc.serviceCode);
    return servicesRedacted ? tc('redacted') : contractedServiceId;
  };
  const responsibleLabel = (r: PatientResponsibleDetail) =>
    [r.firstName, r.lastName].filter(Boolean).join(' ').trim() || r.relationship || r.id;
  // Mesma chave i18n do editor de cobertura (`CoverageEmergencyContactsEditor.tsx`) — não duplica rótulo.
  const coverageLabel = (c: PatientCoverageEmergencyContact) =>
    `${c.name} · ${t(`admin.patients.detail.coverageCard.emergencyContactKinds.${c.kind}`)}`;
  const professionalLabel = (p: PatientProfessionalDetail) => p.name ?? tc('serviceUnknown');
  /** Rótulo do `kind` pro aviso de contato removido — as MESMAS chaves dos labels dos campos, sem duplicar i18n. */
  const contactKindLabel = (kind: ResolvedTherapeuticContactKind): string => {
    if (kind === 'RESPONSIBLE') return tf('responsibles');
    if (kind === 'EXTERNAL') return tf('externalContacts');
    if (kind === 'COVERAGE') return tf('coverageContacts');
    return tf('careTeam');
  };

  /** MACRO travado (D328/R5): TEXTO, nunca input `disabled`/`readOnly`. */
  const lockedText = (text: string, testId: string) => (
    <Text as="p" size="sm" color="primary" className="whitespace-pre-wrap" data-clarity-mask="True" data-testid={testId}>{text}</Text>
  );
  const lockedList = (items: { id: string; label: string }[], testId: string) =>
    items.length === 0
      ? <Text as="span" size="sm" color="muted" data-testid={testId}>—</Text>
      : (
        <ul className="list-disc pl-5" data-testid={testId}>
          {items.map((i) => <li key={i.id}><Text as="span" size="sm" color="primary">{i.label}</Text></li>)}
        </ul>
      );

  const flatPanel = (): JSX.Element => (
    <>
      <FormField label={tc('specificObjectives')} htmlFor="tp-specificObjectives" labelSize="compact" required={!isMacroLocked('specificObjectiveIds')}>
        {/* `isMacroLocked` só é `true` com `isEditing` (⇒ `from !== null`, checado ali em cima) — `from!` fecha o tipo sem reabrir um `?? []` de fato inatingível. */}
        {isMacroLocked('specificObjectiveIds')
          ? lockedList(from!.specificObjectives, 'tp-specificObjectives-locked')
          : <Combobox multiple id="tp-specificObjectives" options={optionsOf('specific-objectives', from?.specificObjectives)} value={specificObjectiveIds} onChange={touch(setSpecificObjectiveIds)} placeholder={tf('selectPlaceholder')} inputSize="compact" />}
      </FormField>
      <FormField label={tc('activitiesPlan')} htmlFor="tp-activities" labelSize="compact" required={!isMacroLocked('activityIds')}>
        {isMacroLocked('activityIds')
          ? lockedList(sortAlphabeticallyEs(from!.activities), 'tp-activities-locked')
          : <Combobox multiple id="tp-activities" options={optionsOf('activities', from?.activities)} value={activityIds} onChange={touch(setActivityIds)} placeholder={tf('selectPlaceholder')} inputSize="compact" />}
      </FormField>
    </>
  );

  /** Alça da lista de sinais que os blocos usam: linhas atuais de um item e a troca (D842). */
  const omEditing = { rowsOf: (itemKind: OmItemKind, itemId: string): readonly string[] => omState[omItemKey(itemKind, itemId)] ?? [], onChange: setOmRows };

  /** "Editar" de versão `byDiagnosis`: blocos só leitura (MACRO); "Nuevo": blocos da cascata (Paso 3 e 4). */
  const byDiagnosisPanel = (): JSX.Element => (
    <div className="flex flex-col gap-4" data-testid="tp-diagnosis-blocks">
      {isEditing
        ? (from?.diagnosisPlans ?? []).map((plan) => (
          <TherapeuticProjectDiagnosisBlockReadOnly
            key={plan.diagnosisUri}
            title={diagnosisTitleOf(plan.diagnosisUri)}
            plan={plan}
            omSignals={clinicalRedacted ? undefined : omEditing}
            answerKindOf={answerKindOfFrozen}
          />
        ))
        : (
          <>
            {cascadeApi.error && <Text size="sm" className="text-red-700" role="alert" data-testid="tp-cascade-error">{tt('cascadeError')}</Text>}
            {cascadeApi.blocks.map((block, index) => (
              <TherapeuticProjectDiagnosisBlock
                key={block.diagnosisUri}
                title={diagnosisTitleOf(block.diagnosisUri)}
                block={block}
                cascade={cascade}
                showIncomplete={touchedBlocks.includes(block.diagnosisUri) && !cascade.isBlockComplete(block.diagnosisUri)}
                disabled={saving}
                omSignals={clinicalRedacted ? undefined : omEditing}
                refusal={saveBlockError?.diagnosisIndex === index ? saveBlockError.message : undefined}
                onToggleObjective={(id) => { touchBlock(block.diagnosisUri); cascadeApi.toggleObjective(block.diagnosisUri, id); onDirty(); }}
                onToggleActivity={(id) => { touchBlock(block.diagnosisUri); cascadeApi.toggleActivity(block.diagnosisUri, id); onDirty(); }}
              />
            ))}
          </>
        )}
    </div>
  );

  /** Strategy por `objectivesLayout` (DD-21): um painel por formato. */
  const planPanels: Record<ObjectivesLayoutName, () => JSX.Element> = { flat: flatPanel, byDiagnosis: byDiagnosisPanel };

  return (
    <form
      className="flex flex-col gap-6"
      data-testid="therapeutic-project-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (!canSave) return;
        const contactRefs: ContactRef[] = [
          ...responsibleIds.map((id) => ({ kind: 'RESPONSIBLE' as const, id })),
          ...externalIds.map((id) => ({ kind: 'EXTERNAL' as const, id })),
          ...coverageIds.map((id) => ({ kind: 'COVERAGE' as const, id })),
        ];
        // `canSave` já exige modalidade escolhida; o cast só fecha o tipo (`'' | TherapeuticModality`).
        onSubmit({
          contractedServiceId,
          modality: modality as TherapeuticModality,
          diagnoses,
          clinicalContext: clinicalContext.trim(),
          generalObjective: generalObjective.trim(),
          ...planForBody,
          // D842 (DC-19): "Nuevo" manda a lista só se houver; "Editar" só se o operador mexeu (omitido = herda a da origem; `[]` = nenhuma).
          ...(isEditing ? (omTouched ? { omSignals: omSignalsPayload(omState, selectedItems) } : {}) : (omSignalsPayload(omState, selectedItems).length > 0 ? { omSignals: omSignalsPayload(omState, selectedItems) } : {})),
          startDate,
          endDate,
          contactRefs,
          careTeamIds,
          contactStatus,
        });
      }}
    >
      {clinicalRedacted && (
        <Text size="sm" className="text-amber-700" data-testid="tp-form-redacted">{tf('redactedCannotEdit')}</Text>
      )}
      {removedInactiveContacts.length > 0 && (
        <Text size="sm" className="text-amber-700" data-testid="tp-form-contact-removed">
          {tf('contactRemovedInactive', {
            kinds: removedInactiveContacts.map((g) => `${contactKindLabel(g.kind)} (${g.count})`).join(', '),
          })}
        </Text>
      )}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-x-12 gap-y-6">
        <div className="flex flex-col gap-6">
          <FormField label={isEditing ? tf('service') : tt('stepService')} htmlFor="tp-service" labelSize="compact" required={!isMacroLocked('contractedServiceId')}>
            {isMacroLocked('contractedServiceId')
              ? lockedText(lockedServiceLabel(), 'tp-service-locked')
              : (
                <>
                  <Combobox
                    id="tp-service"
                    inputSize="compact"
                    value={contractedServiceId}
                    onChange={touch(setContractedServiceId)}
                    placeholder={tf('servicePlaceholder')}
                    options={activeServices.map((s) => ({
                      value: s.id,
                      label: `${t(`admin.patients.detail.contractedServicesCard.serviceTypes.${s.serviceCode}`, s.serviceCode)}${s.scheduleHours > 0 ? ` · ${s.scheduleHours} h/sem` : ''}`,
                    }))}
                    data-testid="tp-service"
                  />
                  {/* D113: `activeServices` vazio por REDAÇÃO (sem `patient_services:read`) não é
                      "sem serviço contratado ativo" — é "não posso ver". O marcador de redação
                      (`tc('redacted')`, já usado no card e na view) entra no lugar do aviso de
                      "precisa de serviço", nunca os dois juntos nem o errado. */}
                  {activeServices.length === 0 && (
                    <Text size="xs" className="text-amber-700" data-testid={servicesRedacted ? 'tp-service-redacted' : 'tp-no-service'}>
                      {servicesRedacted ? tc('redacted') : tf('noActiveService')}
                    </Text>
                  )}
                </>
              )}
          </FormField>

          <FormField label={tc('modality')} htmlFor="tp-modality" labelSize="compact" required>
            <Combobox
              id="tp-modality"
              inputSize="compact"
              value={modality}
              onChange={(v) => touch(setModality)(v as TherapeuticModality)}
              placeholder={tf('modalityPlaceholder')}
              options={THERAPEUTIC_MODALITIES.map((m) => ({ value: m, label: t(`admin.patients.detail.therapeuticProjectCard.modalityOptions.${m}`, m) }))}
              data-testid="tp-modality"
            />
          </FormField>

          <div className="flex flex-col gap-2" data-testid="tp-diagnoses">
            <FormField label={isEditing ? tc('cid') : tt('stepDiagnoses')} htmlFor="tp-icd" labelSize="compact" required={!isMacroLocked('diagnoses')}>
              {!isMacroLocked('diagnoses') && <IcdSearchCombobox id="tp-icd" onSelect={addDiagnosis} disabled={saving || diagnosesBlocked} />}
            </FormField>
            {diagnosesBlocked && <Text size="xs" className="text-amber-700" data-testid="tp-choose-service-first">{tt('chooseServiceFirst')}</Text>}
            <ul className="flex flex-wrap gap-2" data-clarity-mask="True">
              {diagnoses.map((d) => (
                <li key={d.uri} className="inline-flex items-center gap-2 rounded-lg border border-gray-600 px-3 py-1.5" data-testid="tp-diagnosis-chip">
                  <Text as="span" size="sm" color="primary">{d.title}</Text>
                  {!isMacroLocked('diagnoses') && (
                    <button type="button" onClick={() => touch(setDiagnoses)(diagnoses.filter((x) => x.uri !== d.uri))} aria-label={tf('removeDiagnosis', { title: d.title })} className="text-gray-700 hover:text-red-600">
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </li>
              ))}
            </ul>
          </div>

          {isMacroLocked('clinicalContext')
            ? <FormField label={tc('currentClinicalContext')} labelSize="compact">{lockedText(clinicalContext, 'tp-clinicalContext-locked')}</FormField>
            : (
              // O campo é não-controlado (molde `register`): `defaultValue` é o que enche o textarea; `value` só alimenta o contador.
              <ClinicalTextareaField id="tp-clinicalContext" label={tc('currentClinicalContext')} value={clinicalContext} defaultValue={clinicalContext} maxChars={THERAPEUTIC_TEXT_MAX} rows={6} onChange={(e) => touch(setClinicalContext)(e.target.value)} disabled={clinicalRedacted} />
            )}
          {isMacroLocked('generalObjective')
            ? <FormField label={tc('generalObjective')} labelSize="compact">{lockedText(generalObjective, 'tp-generalObjective-locked')}</FormField>
            : (
              <ClinicalTextareaField id="tp-generalObjective" label={tc('generalObjective')} value={generalObjective} defaultValue={generalObjective} maxChars={THERAPEUTIC_TEXT_MAX} rows={5} onChange={(e) => touch(setGeneralObjective)(e.target.value)} disabled={clinicalRedacted} />
            )}
        </div>

        <div className="flex flex-col gap-6">
          {planPanels[layout]()}
          {/* Sem "Tipo de patología": deriva dos CID-11 no servidor (Gabriel 08/09; D163/D164) — máscara invisível na tela (DEC-09). */}
          <div className="grid grid-cols-2 gap-4">
            <FormField label={tf('startDate')} htmlFor="tp-startDate" labelSize="compact" required>
              <Input id="tp-startDate" type="date" inputSize="compact" value={startDate} onChange={(e) => touch(setStartDate)(e.target.value)} data-testid="tp-startDate" />
            </FormField>
            <FormField label={tf('endDate')} htmlFor="tp-endDate" labelSize="compact" required error={endDate && endDate < startDate ? tf('endBeforeStart') : undefined}>
              <Input id="tp-endDate" type="date" inputSize="compact" value={endDate} onChange={(e) => touch(setEndDate)(e.target.value)} data-testid="tp-endDate" />
            </FormField>
          </div>

          {/* Contato por seleção (PR-7, MICRO — sempre editável): só ativos, já filtrados pelo servidor. */}
          {/* spec 048: cada campo tem também "Todavía no hay registro" / "No necesita" (exclusivos com a seleção). */}
          {([
            ['RESPONSIBLE', 'responsibles', tf('responsibles'), contactOptionsOf(responsibles.map((r) => ({ id: r.id, label: responsibleLabel(r) }))), responsibleIds, touch(setResponsibleIds)],
            ['EXTERNAL', 'externalContacts', tf('externalContacts'), contactOptionsOf(externalContacts.map((c) => ({ id: c.id, label: c.name }))), externalIds, touch(setExternalIds)],
            ['COVERAGE', 'coverageContacts', tf('coverageContacts'), contactOptionsOf(coverageEmergencyContacts.map((c) => ({ id: c.id, label: coverageLabel(c) }))), coverageIds, touch(setCoverageIds)],
            ['CARE_TEAM', 'careTeam', tf('careTeam'), contactOptionsOf(professionals.map((p) => ({ id: p.id, label: professionalLabel(p) }))), careTeamIds, touch(setCareTeamIds)],
          ] as const).map(([kind, key, label, options, ids, setIds]) => (
            <TherapeuticProjectContactField
              key={kind}
              fieldKey={key}
              label={label}
              options={options}
              value={ids}
              onChange={setIds}
              status={contactStatus[kind] ?? null}
              onStatusChange={setStatusOf(kind)}
              inheritedDeadline={inheritedDeadlineOf(kind)}
              placeholder={tf('selectPlaceholder')}
            />
          ))}
        </div>
      </div>

      {saveError && (
        <div className="border border-red-300 bg-red-50 rounded-lg px-4 py-3" role="alert" data-testid="tp-form-error">
          <Text size="sm" className="text-red-700">{saveError}</Text>
        </div>
      )}

      <div className="flex justify-end gap-3 pt-2 border-t border-slate-100">
        <Button type="button" variant="outline" onClick={onCancel} disabled={saving}>{t('common.cancel')}</Button>
        <Button type="submit" variant="primary" disabled={!canSave} data-testid="tp-save">
          {saving ? tf('saving') : tf('save')}
        </Button>
      </div>
    </form>
  );
}
