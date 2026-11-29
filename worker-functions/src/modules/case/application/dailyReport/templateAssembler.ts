/**
 * Monta o molde de UMA guarda a partir do PTI vigente (DC-4). Compartilhado por `GetReportTemplates` (o app baixa) e `SubmitDailyReport`
 * (o servidor valida contra o MESMO molde): um dono da regra de "o que se pergunta".
 *
 * Duas metades, porque o rótulo da OM é cifrado e o KMS não roda com conexão aberta (DC-20): `templateInputsOf` LÊ (dentro da transação, sem KMS) e
 * `templateFrom` monta (pura, depois), recebendo a lista da OM já aberta (`openOmLabels`) ou sem rótulo (`withoutLabels`).
 */
import type { DailyReportTx, ProjectVersionRef, SealedOmOptionsByItem } from '../ports/DailyReportPort';
import { DailyReportTemplate, type ActivityRow, type ObjectiveRow, type OmOptionsByItem, type ScaleCatalog } from '../../domain/DailyReport';

export interface TemplateInputs {
  version: ProjectVersionRef;
  objectives: ObjectiveRow[];
  activities: ActivityRow[];
  omOptions: SealedOmOptionsByItem;
}

/** Lê do banco o que o molde precisa (`null` = sem PTI vigente). Nenhuma chamada de rede. */
export async function templateInputsOf(tx: DailyReportTx, version: ProjectVersionRef | null): Promise<TemplateInputs | null> {
  if (version === null) return null;
  const items = await tx.catalogItems(version.objectiveIds, version.activityIds);
  // item OM só entra no molde com a lista de sinais da versão (DC-9).
  return { version, objectives: items.objectives, activities: items.activities, omOptions: await tx.omOptionsOf(version.id) };
}

/** Pura: monta o molde. `omOptions` = lista da OM já com (ou sem) rótulo. */
export function templateFrom(inputs: TemplateInputs | null, catalog: ScaleCatalog, omOptions: OmOptionsByItem): DailyReportTemplate {
  if (inputs === null) return DailyReportTemplate.withoutProject();
  return DailyReportTemplate.build(inputs.version.id, inputs.objectives, inputs.activities, catalog, omOptions);
}
