/**
 * prescreeningCleanup.ts — limpeza por id da jornada de prescreening (spec 120, DF-13).
 * Apaga vaga + worker is_test pela rota por-id e PROVA o 404; qualquer pendência LANÇA.
 * Só ids/status saem na mensagem (nunca corpo de resposta).
 */
import type { TeardownApi } from './teardown';

export async function cleanupPrescreeningFixtures(
  api: TeardownApi,
  ids: { workerId?: string; vacancyId?: string },
): Promise<void> {
  const jobPostings = ids.vacancyId ? [ids.vacancyId] : [];
  const workers = ids.workerId ? [ids.workerId] : [];
  if (!jobPostings.length && !workers.length) return;
  const problems: string[] = [];
  const res = await api.post('/api/admin/test-fixtures/cleanup', { data: { ids: { jobPostings, workers } } });
  if (res.status() < 200 || res.status() > 299) problems.push(`cleanup por id respondeu HTTP ${res.status()}`);
  for (const id of jobPostings) {
    const s = (await api.get(`/api/admin/vacancies/${id}`)).status();
    if (s !== 404) problems.push(`vaga ${id} não sumiu (HTTP ${s})`);
  }
  for (const id of workers) {
    const s = (await api.get(`/api/admin/workers/${id}`)).status();
    if (s !== 404) problems.push(`worker ${id} não sumiu (HTTP ${s})`);
  }
  if (problems.length) throw new Error(`LIMPEZA FALHOU: ${problems.join('; ')}`);
}
