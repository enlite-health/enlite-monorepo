/**
 * API of the caregivers' shift change requests (spec 133, B2): `/api/admin/shift-change-requests`. The three routes require the cell
 * `patient_itinerary:update`. The status of a request is derived by the server: the screen re-reads it, never computes it.
 */
import { FirebaseAuthService } from '@infrastructure/services/FirebaseAuthService';
import { ApiError } from './ApiError';

export const SHIFT_CHANGE_FILTERS = ['open', 'lapsed', 'decided'] as const;
export type ShiftChangeFilter = (typeof SHIFT_CHANGE_FILTERS)[number];

export interface ShiftChangeQueueItem {
  id: string;
  workerId: string;
  workerName: string | null;
  caseNumber: number | null;
  patientId: string;
  serviceId: string;
  onDate: string;
  startTime: string;
  endTime: string;
  kind: 'TIME' | 'CANCEL' | 'OTHER';
  receivedAt: string;
  status: 'OPEN' | 'RELEASED' | 'DECLINED' | 'LAPSED';
  lapsedCause: 'REPLACED' | 'SHIFT_STARTED' | 'SHIFT_NO_LONGER_HERS' | null;
  decidedAt: string | null;
}

export interface ShiftChangeQueuePage {
  country: string;
  countries: string[];
  /** May be empty with `nextCursor` filled: only a `null` cursor means the end. */
  items: ShiftChangeQueueItem[];
  nextCursor: string | null;
}

export interface ShiftChangeAnswer {
  id: string;
  status: 'RELEASED' | 'DECLINED';
  /** She is off the shift, but attendance could not say whether she had already checked in. */
  presenceUnverified?: true;
}

const PATH = '/api/admin/shift-change-requests';

export class AdminShiftChangeRequestsApiService {
  private static readonly authService = new FirebaseAuthService();

  private static baseURL(): string {
    return (import.meta as unknown as { env: Record<string, string> }).env?.VITE_API_WORKER_FUNCTIONS_URL ?? 'http://localhost:8080';
  }

  private static async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const token = await AdminShiftChangeRequestsApiService.authService.getIdToken();
    const response = await fetch(`${AdminShiftChangeRequestsApiService.baseURL()}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const json = (await response.json().catch(() => ({}))) as { success?: boolean; data?: T; code?: string; error?: string };
    if (!response.ok || json.data === undefined) {
      throw new ApiError({ success: false, error: json.error ?? json.code ?? `HTTP ${response.status}`, code: json.code }, response.status);
    }
    return json.data;
  }

  static getQueue(query: { filter: ShiftChangeFilter; country?: string; cursor?: string }): Promise<ShiftChangeQueuePage> {
    const params = new URLSearchParams({ filter: query.filter });
    if (query.country) params.set('country', query.country);
    if (query.cursor) params.set('cursor', query.cursor);
    return AdminShiftChangeRequestsApiService.request('GET', `${PATH}?${params}`);
  }

  static decline(requestId: string): Promise<ShiftChangeAnswer> {
    return AdminShiftChangeRequestsApiService.request('POST', `${PATH}/${encodeURIComponent(requestId)}/decline`);
  }

  /** No substitute from this screen: whoever covers the day is chosen on the itinerary. */
  static release(requestId: string, reasonCode: string): Promise<ShiftChangeAnswer> {
    return AdminShiftChangeRequestsApiService.request('POST', `${PATH}/${encodeURIComponent(requestId)}/release`, { reasonCode, substituteWorkerId: null });
  }
}
