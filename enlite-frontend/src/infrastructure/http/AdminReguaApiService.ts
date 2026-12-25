/**
 * AdminReguaApiService — ações do recrutador sobre os sinais da régua de comunicação (spec 123, DF-14).
 * Serviço próprio (mesmo padrão do AdminFunnelStageMessagesApiService): o AdminApiService já está no teto de linhas.
 */
import { FirebaseAuthService } from '@infrastructure/services/FirebaseAuthService';
import type { ReguaSignalResolution } from '@domain/entities/ReguaSignal';

const authService = new FirebaseAuthService();

function getBaseURL(): string {
  return (import.meta as { env?: Record<string, string> }).env?.VITE_API_WORKER_FUNCTIONS_URL || 'http://localhost:8080';
}

export const AdminReguaApiService = {
  /** "Ligação feita" / "Aprovar para encuadre" / "Encerrar". 409 = sinal já resolvido; 403 = sem a permissão do Kanban. */
  async resolveSignal(vacancyId: string, signalId: string, resolution: ReguaSignalResolution): Promise<void> {
    const token = await authService.getIdToken();
    const response = await fetch(`${getBaseURL()}/api/admin/vacancies/${vacancyId}/regua-signals/${signalId}/resolve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify({ resolution }),
    });
    const json = await response.json();
    if (!json.success) throw new Error(json.error || `HTTP ${response.status}`);
  },
};
