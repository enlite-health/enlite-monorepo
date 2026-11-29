/**
 * Bloco por diagnóstico do PTI (091, §9.8, DF-6): título do diagnóstico, Paso 3 "Objetivos específicos"
 * (checkbox com título + descrição) e Paso 4 "Actividades" (só as dos objetivos marcados, agrupadas sob o
 * objetivo; título + descrição + frecuencia; desabilitado sem objetivo marcado).
 *
 * Duas peças: `TherapeuticProjectDiagnosisBlock` (editável, lê a regra da `TherapeuticCascade`) e
 * `TherapeuticProjectDiagnosisBlockReadOnly` (snapshot congelado, "Editar" de versão `byDiagnosis`: MACRO só leitura).
 * Padrão: Strategy por tabela `status -> corpo` (`BODY_BY_STATUS`), sem if/switch por status (DD-20).
 * `data-clarity-mask` nos textos do catálogo/diagnóstico (dado de saúde, lex C8).
 */
import { useTranslation } from 'react-i18next';
import type { TherapeuticCascade } from '@domain/entities/TherapeuticCascade';
import type {
  CascadeAnswerKind,
  CascadeBlock,
  CascadeBlockStatus,
  DiagnosisPlanSnapshot,
  OmItemKind,
} from '@domain/entities/TherapeuticProject';
import { Checkbox } from '@presentation/components/atoms/Checkbox';
import { Text } from '@presentation/components/atoms/Text';
import type { OmSignalsHandle } from './omSignals';
import { OmSignalsField } from './OmSignalsField';

type Translate = (key: string, opts?: Record<string, unknown>) => string;

const useFormText = (): Translate => {
  const { t } = useTranslation();
  return (key, opts) => t(`therapeuticProjectForm.${key}`, opts ?? {});
};

const domId = (...parts: string[]): string => parts.join('-').replace(/[^A-Za-z0-9_-]/g, '_');

function ItemText({ label, description, frequency, tt }: { label: string; description: string | null; frequency?: string | null; tt: Translate }): JSX.Element {
  return (
    <span className="flex flex-col" data-clarity-mask="True">
      <Text as="span" size="sm" color="primary">{label}</Text>
      {description && <Text as="span" size="xs" color="muted">{description}</Text>}
      {frequency && <Text as="span" size="xs" color="muted" data-testid="tp-activity-frequency">{tt('frequency', { value: frequency })}</Text>}
    </span>
  );
}

function BlockTitle({ title, testId }: { title: string; testId: string }): JSX.Element {
  return <Text as="p" size="sm" color="primary" className="font-semibold" data-clarity-mask="True" data-testid={testId}>{title}</Text>;
}

/** Campo da lista de sinais de um item da escala OM (D842) — só existe com a alça do formulário (sem ela, p. ex. sem `patient_clinical:read`, nada aparece). */
function OmField({ handle, itemKind, itemId, uri, disabled }: { handle?: OmSignalsHandle; itemKind: OmItemKind; itemId: string; uri: string; disabled?: boolean }): JSX.Element | null {
  return handle
    ? <OmSignalsField idPrefix={domId(itemKind, uri, itemId)} rows={handle.rowsOf(itemKind, itemId)} onChange={(rows) => handle.onChange(itemKind, itemId, rows)} disabled={disabled} />
    : null;
}

/** `answerKind` é do servidor (DC-21): o front só LÊ `MULTI_CHOICE`, nunca recalcula "é OM". */
const isOm = (kind: CascadeAnswerKind | null | undefined): boolean => kind === 'MULTI_CHOICE';

// ── Editável ────────────────────────────────────────────────────────────────

interface BlockProps {
  /** Título do diagnóstico (o chip do passo 2). */
  title: string;
  block: CascadeBlock;
  cascade: TherapeuticCascade;
  /** `planIncomplete` visível (o operador já mexeu neste bloco e ele ainda reprova). */
  showIncomplete: boolean;
  disabled?: boolean;
  /** Frase da recusa do servidor para ESTE bloco (422 `ptp_plan_*`, DD-21). */
  refusal?: string;
  onToggleObjective: (objectiveId: string) => void;
  onToggleActivity: (activityId: string) => void;
  /** Lista de sinais da OM (D842): alça do formulário; ausente (ex.: sem `patient_clinical:read`) = o campo não existe. */
  omSignals?: OmSignalsHandle;
}

function CatalogBody({ block, cascade, disabled, omSignals, onToggleObjective, onToggleActivity, tt }: BlockProps & { tt: Translate }): JSX.Element {
  const uri = block.diagnosisUri;
  const canPick = cascade.canPickActivities(uri);
  return (
    <>
      <fieldset className="flex flex-col gap-2" data-testid={`tp-objectives-${uri}`}>
        <legend className="text-xs font-medium text-gray-800 mb-1">{tt('stepObjectives')}</legend>
        {block.objectives.map((o) => (
          <Checkbox
            key={o.id}
            id={domId('tp-obj', uri, o.id)}
            data-testid={`tp-obj-${uri}-${o.id}`}
            checked={cascade.isObjectiveSelected(uri, o.id)}
            disabled={disabled}
            onChange={() => onToggleObjective(o.id)}
            labelContent={<ItemText label={o.label} description={o.description} tt={tt} />}
          />
        ))}
        {block.objectives.filter((o) => isOm(o.answerKind) && cascade.isObjectiveSelected(uri, o.id)).map((o) => (
          <OmField key={o.id} handle={omSignals} itemKind="objective" itemId={o.id} uri={uri} disabled={disabled} />
        ))}
      </fieldset>
      <fieldset className="flex flex-col gap-3" disabled={!canPick} data-testid={`tp-activities-${uri}`}>
        <legend className="text-xs font-medium text-gray-800 mb-1">{tt('stepActivities')}</legend>
        {!canPick && <Text size="xs" color="muted" data-testid={`tp-pick-objective-${uri}`}>{tt('pickObjectiveFirst')}</Text>}
        {cascade.selectedObjectives(uri).map((o) => (
          <div key={o.id} className="flex flex-col gap-2" data-testid={`tp-activity-group-${uri}-${o.id}`}>
            <Text as="span" size="xs" color="muted" className="font-medium" data-clarity-mask="True">{o.label}</Text>
            {o.activities.map((a) => (
              <Checkbox
                key={a.id}
                id={domId('tp-act', uri, o.id, a.id)}
                data-testid={`tp-act-${uri}-${o.id}-${a.id}`}
                checked={cascade.isActivitySelected(uri, a.id)}
                disabled={disabled || !canPick}
                onChange={() => onToggleActivity(a.id)}
                labelContent={<ItemText label={a.label} description={a.description} frequency={a.suggestedFrequency} tt={tt} />}
              />
            ))}
            {o.activities.filter((a) => isOm(a.answerKind) && cascade.isActivitySelected(uri, a.id)).map((a) => (
              <OmField key={a.id} handle={omSignals} itemKind="activity" itemId={a.id} uri={uri} disabled={disabled} />
            ))}
          </div>
        ))}
      </fieldset>
    </>
  );
}

function NoCatalogBody({ block, tt }: BlockProps & { tt: Translate }): JSX.Element {
  return <Text size="sm" className="text-amber-700" data-testid={`tp-no-catalog-${block.diagnosisUri}`}>{tt('noCatalog')}</Text>;
}

/** Strategy por tabela: o status do back (dono de "tem catálogo", DD-20) escolhe o corpo; sem catálogo, aviso e nenhuma escolha. */
const BODY_BY_STATUS: Readonly<Record<CascadeBlockStatus, (p: BlockProps & { tt: Translate }) => JSX.Element>> = {
  ok: CatalogBody,
  no_category: NoCatalogBody,
  no_catalog: NoCatalogBody,
};

export function TherapeuticProjectDiagnosisBlock(props: BlockProps): JSX.Element {
  const tt = useFormText();
  const Body = BODY_BY_STATUS[props.block.status];
  return (
    <section className="flex flex-col gap-3 rounded-lg border border-gray-600 p-4" data-testid={`tp-block-${props.block.diagnosisUri}`} data-status={props.block.status}>
      <BlockTitle title={props.title} testId={`tp-block-title-${props.block.diagnosisUri}`} />
      <Body {...props} tt={tt} />
      {props.showIncomplete && (
        <Text size="xs" className="text-red-600" role="alert" data-testid={`tp-plan-incomplete-${props.block.diagnosisUri}`}>{tt('planIncomplete')}</Text>
      )}
      {props.refusal && (
        <Text size="xs" className="text-red-600" role="alert" data-testid={`tp-block-refusal-${props.block.diagnosisUri}`}>{props.refusal}</Text>
      )}
    </section>
  );
}

// ── Só leitura (snapshot da versão `byDiagnosis`) ───────────────────────────

interface ReadOnlyProps {
  title: string;
  plan: DiagnosisPlanSnapshot;
  /** D842: alça da lista de sinais (a lista é MICRO: editável mesmo com o plano congelado) e a escala de cada item congelado, lida do catálogo vivo. */
  omSignals?: OmSignalsHandle;
  answerKindOf?: (itemKind: OmItemKind, itemId: string) => CascadeAnswerKind | null | undefined;
}

export function TherapeuticProjectDiagnosisBlockReadOnly({ title, plan, omSignals, answerKindOf }: ReadOnlyProps): JSX.Element {
  const tt = useFormText();
  const uri = plan.diagnosisUri;
  const itemKindOf: Record<'objectives' | 'activities', OmItemKind> = { objectives: 'objective', activities: 'activity' };
  const list = (items: ReadonlyArray<{ id: string; label: string; description: string | null; suggestedFrequency?: string | null }>, kind: 'objectives' | 'activities') =>
    items.length === 0
      ? <Text as="span" size="sm" color="muted" data-testid={`tp-${kind}-locked-${uri}`}>—</Text>
      : (
        <ul className="list-disc pl-5" data-testid={`tp-${kind}-locked-${uri}`}>
          {items.map((i) => (
            <li key={i.id}>
              <ItemText
                label={i.label}
                description={i.description}
                frequency={i.suggestedFrequency}
                tt={tt}
              />
              {isOm(answerKindOf?.(itemKindOf[kind], i.id)) && <OmField handle={omSignals} itemKind={itemKindOf[kind]} itemId={i.id} uri={uri} />}
            </li>
          ))}
        </ul>
      );
  return (
    <section className="flex flex-col gap-3 rounded-lg border border-gray-600 p-4" data-testid={`tp-block-${uri}`}>
      <BlockTitle title={title} testId={`tp-block-title-${uri}`} />
      <Text as="span" size="xs" color="muted" className="font-medium">{tt('stepObjectives')}</Text>
      {list(plan.objectives, 'objectives')}
      <Text as="span" size="xs" color="muted" className="font-medium">{tt('stepActivities')}</Text>
      {list(plan.activities, 'activities')}
    </section>
  );
}
