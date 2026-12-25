import { FirebaseAuthService } from '@infrastructure/services/FirebaseAuthService';
import type { PrescreeningAnswersResult } from '@domain/entities/PrescreeningAnswers';

const authService = new FirebaseAuthService();

/** GET das respostas da pre-selecao (exige `prescreening_answers:read`). Falha de rede/HTTP que nao seja 200/NONE/502 vira UNAVAILABLE, nunca NONE. */
export async function fetchPrescreeningAnswers(vacancyId: string, workerId: string): Promise<PrescreeningAnswersResult> {
  const base = (import.meta as unknown as { env: Record<string, string> }).env?.VITE_API_WORKER_FUNCTIONS_URL ?? 'http://localhost:8080';
  try {
    const token = await authService.getIdToken();
    const res = await fetch(`${base}/api/admin/vacancies/${vacancyId}/workers/${workerId}/prescreening-answers`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    if (res.status !== 200) return { source: 'UNAVAILABLE' };
    const body = (await res.json()) as PrescreeningAnswersResult;
    return body.source === 'SERVICE' || body.source === 'TALENTUM' || body.source === 'NONE' ? body : { source: 'UNAVAILABLE' };
  } catch {
    return { source: 'UNAVAILABLE' };
  }
}
