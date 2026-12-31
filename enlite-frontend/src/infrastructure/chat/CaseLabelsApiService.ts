/** `POST /api/admin/chat/case-labels` (worker-functions): the case number and patient name behind each external reference. */
import type { CaseLabelReader, PatientCaseLabel } from '@domain/repositories/CaseLabelReader';
import { FirebaseAuthService } from '@infrastructure/services/FirebaseAuthService';
import { ApiError } from '@infrastructure/http/ApiError';

/** The chat routes of worker-functions: what identifies a person goes in the body, never in the URL. */
export async function postAdminChat<T>(route: string, body: unknown): Promise<T> {
  const base =
    (import.meta as unknown as { env: Record<string, string> }).env?.VITE_API_WORKER_FUNCTIONS_URL ?? 'http://localhost:8080';
  const token = await new FirebaseAuthService().getIdToken();
  const response = await fetch(`${base}/api/admin/chat/${route}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  });
  const json = (await response.json().catch(() => ({}))) as { data?: T; code?: string; error?: string };
  if (!response.ok || !json.data) {
    throw new ApiError({ success: false, error: json.error ?? json.code ?? `HTTP ${response.status}`, code: json.code }, response.status);
  }
  return json.data;
}

export class CaseLabelsApiService implements CaseLabelReader {
  async read(refs: string[]): Promise<PatientCaseLabel[]> {
    return (await postAdminChat<{ labels: PatientCaseLabel[] }>('case-labels', { refs })).labels;
  }
}
