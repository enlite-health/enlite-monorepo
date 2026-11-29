/**
 * Monta o molde de UMA guarda a partir do PTI vigente (DC-4). Compartilhado por `GetReportTemplates` (o app baixa) e `SubmitDailyReport`
 * (o servidor valida contra o MESMO molde): um dono da regra de "o que se pergunta".
 */
import type { DailyReportTx, ProjectVersionRef } from '../ports/DailyReportPort';
import { DailyReportTemplate, type ScaleCatalog } from '../../domain/DailyReport';

export async function templateOf(
  tx: DailyReportTx, catalog: ScaleCatalog, version: ProjectVersionRef | null, withLabels = false,
): Promise<DailyReportTemplate> {
  if (version === null) return DailyReportTemplate.withoutProject();
  const items = await tx.catalogItems(version.objectiveIds, version.activityIds);
  // item OM só entra no molde com a lista de sinais da versão (DC-9). `withLabels`: só o GET do molde decifra os rótulos (o PUT confere ids).
  const omOptions = await tx.omOptionsOf(version.id, withLabels);
  return DailyReportTemplate.build(version.id, items.objectives, items.activities, catalog, omOptions);
}
