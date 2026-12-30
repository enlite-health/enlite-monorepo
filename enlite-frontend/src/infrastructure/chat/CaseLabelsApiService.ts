/** `POST /api/admin/chat/case-labels` (worker-functions): the case number of each conversation's external reference. */
import type { CaseLabel } from '@domain/entities/Chat';
import type { CaseLabelReader } from '@domain/repositories/CaseLabelReader';
import { FirebaseAuthService } from '@infrastructure/services/FirebaseAuthService';
import { ApiError } from '@infrastructure/http/ApiError';

export class CaseLabelsApiService implements CaseLabelReader {
  private readonly authService = new FirebaseAuthService();

  async read(refs: string[]): Promise<CaseLabel[]> {
    const base =
      (import.meta as unknown as { env: Record<string, string> }).env?.VITE_API_WORKER_FUNCTIONS_URL ?? 'http://localhost:8080';
    const token = await this.authService.getIdToken();
    const response = await fetch(`${base}/api/admin/chat/case-labels`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify({ refs }),
    });
    const json = (await response.json().catch(() => ({}))) as { data?: { labels: CaseLabel[] }; code?: string; error?: string };
    if (!response.ok || !json.data) {
      throw new ApiError({ success: false, error: json.error ?? json.code ?? `HTTP ${response.status}`, code: json.code }, response.status);
    }
    return json.data.labels;
  }
}
