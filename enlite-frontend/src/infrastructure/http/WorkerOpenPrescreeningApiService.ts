import { FirebaseAuthService } from '@infrastructure/services/FirebaseAuthService';

/**
 * GET /api/workers/me/prescreening/open → { jobPostingId } da vaga cujo questionário a prestadora deixou aberto (spec 120).
 * Identidade só pelo token. Qualquer falha ou corpo de outra forma (ex.: stub genérico `{success,data}` dos e2e) vira erro:
 * quem chama decide (a raiz do app cai na home, nunca quebra).
 */
class WorkerOpenPrescreeningApiServiceClass {
  private readonly authService = new FirebaseAuthService();
  private readonly baseURL: string = (import.meta as { env?: { VITE_API_WORKER_FUNCTIONS_URL?: string } }).env?.VITE_API_WORKER_FUNCTIONS_URL
    || 'http://localhost:8080';

  async getOpenJobPostingId(): Promise<string | null> {
    const token = await this.authService.getIdToken();
    const response = await fetch(`${this.baseURL}/api/workers/me/prescreening/open`, {
      method: 'GET',
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    });
    if (!response.ok) throw new Error(`HTTP_${response.status}`);
    const body = (await response.json()) as { jobPostingId?: unknown } | null;
    const id = body?.jobPostingId;
    if (id === null) return null;
    if (typeof id !== 'string' || id === '') throw new Error('BAD_BODY');
    return id;
  }
}

export const WorkerOpenPrescreeningApiService = new WorkerOpenPrescreeningApiServiceClass();
