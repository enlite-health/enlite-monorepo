/**
 * AdminNotificationApiService
 *
 * Sino de notificações in-app (spec 022, Bloco 4, T409-T413; `contracts/openapi-notifications.md`).
 * Molde: `AdminConversationApiService.ts` — mesmo `getAuthHeaders`/`requestJson`.
 *
 * FR-015 (regra dura): o servidor nunca monta a frase final — devolve ids/nomes resolvidos, o
 * texto (`admin.notifications.mentioned`/`replied`) é montado AQUI, no cliente, por
 * `buildNotificationText`.
 */
import { FirebaseAuthService } from '@infrastructure/services/FirebaseAuthService';
import { ApiError, type ApiErrorResponse, type ApiResponse, type ApiSuccessResponse } from './ApiError';

export type NotificationTypeCode =
  | 'CONVERSATION_MENTIONED'
  | 'CONVERSATION_REPLIED'
  | 'THERAPEUTIC_PROJECT_CONTACTS_PENDING'
  | 'ADMISSION_TACTIQ_LINK_REQUIRED'
  | 'ADMISSION_TACTIQ_EXTENSION_CHANGED'
  | 'ADMISSION_IMPORT_BLOCKED'
  | 'ITINERARY_UNCOVERED_SHIFTS'
  | 'PEDIDO_IA_NOVO'
  | 'PEDIDO_IA_GRAVE'
  | 'PEDIDO_IA_APLICAR'
  | 'TALENTUM_WEBHOOK_ALARM'
  | 'PRESENCE_OPEN_4H'
  | 'CHECK_IN_REFUSED_NO_ENTRY'
  | 'DAILY_REPORT_PENDING';

/** spec 049: SÓ o motivo (nunca e-mail nem token) — o TEXTO vive no cliente (ES/PT na i18n). */
export type AdmissionTactiqLinkReason = 'missing' | 'broken' | 'wrong_account' | 'seat_missing' | 'seat_pending' | 'seat_ready';
export interface AdmissionTactiqLinkPayload {
  reason: AdmissionTactiqLinkReason;
  /** F3 (D11): a quem o aviso se dirige. Ausente = host (o aviso de sempre). `broken` + `master` = token morto. */
  audience?: 'host' | 'master';
  /** Só na cópia ao Master; ausente = o texto usa o `hostFallback`. */
  hostName?: string;
  /** Host: o Acesso Master já foi avisado. Ausente = não afirmar que avisamos. */
  adminNotified?: boolean;
  /** O vínculo se reativa sozinho quando o assento chegar. Ausente = sim. */
  autoReactivates?: boolean;
  /** F5 (D16): só em `seat_ready` (host). `true` = 1º vínculo da pessoa; `false` = legado que já autorizou antes do assento. Ausente = trate como 1º. */
  firstLink?: boolean;
}

/** spec 050 F15: SÓ o estado novo da extensão (nunca e-mail nem id de perfil) — o TEXTO vive no cliente. */
export type AdmissionTactiqExtensionState = 'installed' | 'missing' | 'disabled';
export interface AdmissionTactiqExtensionPayload {
  state: AdmissionTactiqExtensionState;
}

/**
 * spec 083: aviso de transcrição que não chegou por falta de vínculo do Tactiq. SÓ enums, 2 datas ISO e (na cópia do supervisor) o
 * nome de FUNCIONÁRIO de quem fez a reunião — nunca paciente, código ADM nem id. O TEXTO vive no cliente (es/pt-BR).
 */
export type ImportBlockedStage = 'blocked' | 'reminder' | 'expired' | 'will_be_lost';
export type ImportBlockedKind = 'admission' | 'enquadre';
export type ImportBlockedReason = 'no_link' | 'wrong_account' | 'not_recorded';
export type ImportBlockedAudience = 'host' | 'supervisor';
export interface ImportBlockedPayload {
  stage: ImportBlockedStage;
  kind: ImportBlockedKind;
  reason: ImportBlockedReason;
  audience: ImportBlockedAudience;
  meetingAt: string;
  deadlineAt: string;
  hostName?: string;
}

/** spec 048: SÓ ids e nome de campo (nunca nome do paciente, nº de caso ou data) — o texto é montado no cliente. */
export interface PtContactsPendingPayload {
  cycleId: string;
  versionId: string;
  dayOffset: number;
  fields: Array<'RESPONSIBLE' | 'EXTERNAL' | 'COVERAGE' | 'CARE_TEAM'>;
}

/** spec 069 F4: SÓ ids, contagem e data (nunca nome de paciente nem de prestador) — o texto é montado no cliente. */
export interface ItineraryUncoveredShiftsItem {
  patientId: string;
  serviceId: string;
  /** Turnos sin cubrir do serviço nos próximos dias. */
  shifts: number;
  /** `YYYY-MM-DD` do primeiro turno sin cubrir. */
  firstDate: string;
}
export interface ItineraryUncoveredShiftsPayload {
  operationDate: string;
  items: ItineraryUncoveredShiftsItem[];
}

/** spec 078 M4.4: SÓ ids e enums (nunca assunto nem texto do pedido) — o texto é montado no cliente. */
export interface PedidoIaAplicarPayload {
  pedido_id: string;
  degrau: 3 | 4;
  grave: boolean;
  prazo: 'hoje' | 'semana';
}

/** spec 095 §3.5: SÓ enum + inteiro + data (sem id nem nome); o TEXTO vive no cliente. */
export type TalentumWebhookAlarm = 'inbox_falha' | 'inbox_pendente' | 'veredito_ausente' | 'silencio' | 'CONFLITO_HUMANO' | 'card_divergence';
export interface TalentumWebhookAlarmPayload {
  alarme: TalentumWebhookAlarm;
  quantidade: number;
  desde: string;
}

/** Emenda 077 §5.5: aviso de presença à coordenação — SÓ ids e a data do turno (YYYY-MM-DD); nome e caso só na tela da fila. */
export interface PresenceAlertPayload {
  occurrence_id: string;
  slot_id: string;
  on_date: string;
  worker_id: string;
  service_id: string;
  /** Instantes ISO da janela do turno (hora formatada no cliente, no fuso do país); `null` em aviso antigo. */
  start_time: string | null;
  end_time: string | null;
}

export interface AdminNotification {
  id: string;
  typeCode: NotificationTypeCode;
  actorUid: string;
  actorDisplayName: string | null;
  patientId: string | null;
  /** `null` se o ATOR do evento perdeu `patient_conversation:read` depois de gerar a notificação
   * (D-13) — a UI mostra "um paciente" nesse caso, nunca esconde a notificação inteira. */
  patientDisplayName: string | null;
  conversationId: string | null;
  messageId: string | null;
  /** Item 3 (deep-link, change 022-ux-mencao-e-notificacao): UNGATED, presente sempre que
   * `messageId` existir. `null` quando a mensagem de origem É o root (não é uma reply). */
  rootMessageId: string | null;
  /** Item 2 (card com trecho): MESMO gate de `patientDisplayName` — `null` sem célula
   * `patient_conversation:read`, sem `messageId`, ou se a decifra falhar. Nunca texto clínico
   * fora da resposta HTTP autenticada (regra dura). */
  messageExcerpt: string | null;
  /** spec 048/049: o payload do tipo (`THERAPEUTIC_PROJECT_CONTACTS_PENDING` ou `ADMISSION_TACTIQ_LINK_REQUIRED`); `null` nos de conversa. */
  payload?: PtContactsPendingPayload | AdmissionTactiqLinkPayload | AdmissionTactiqExtensionPayload | ImportBlockedPayload | ItineraryUncoveredShiftsPayload | PedidoIaAplicarPayload | TalentumWebhookAlarmPayload | PresenceAlertPayload | null;
  /** spec 048: número do Caso do paciente (o sino do PT NUNCA mostra o nome); `null` = paciente sem número. */
  patientCaseNumber?: number | null;
  createdAt: string;
  readAt: string | null;
}

export interface ListNotificationsParams {
  unreadOnly?: boolean;
  limit?: number;
}

export class AdminNotificationApiServiceClass {
  private readonly authService = new FirebaseAuthService();
  private readonly baseURL: string;

  constructor() {
    this.baseURL = (import.meta as any).env?.VITE_API_WORKER_FUNCTIONS_URL
      || 'http://localhost:8080';
  }

  private async getAuthHeaders(): Promise<Record<string, string>> {
    const token = await this.authService.getIdToken();
    return token ? { Authorization: `Bearer ${token}` } : {};
  }

  private async requestJson<T>(method: string, path: string, body?: unknown): Promise<T> {
    const headers = await this.getAuthHeaders();
    const response = await fetch(`${this.baseURL}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', ...headers },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const json: ApiResponse<T> = await response.json();
    if (!json.success) throw new ApiError(json as ApiErrorResponse, response.status);
    return (json as ApiSuccessResponse<T>).data;
  }

  async listNotifications(params?: ListNotificationsParams): Promise<AdminNotification[]> {
    const qs = new URLSearchParams();
    if (params?.unreadOnly) qs.set('unread', '1');
    if (params?.limit !== undefined) qs.set('limit', String(params.limit));
    const query = qs.toString() ? `?${qs.toString()}` : '';
    return this.requestJson<AdminNotification[]>('GET', `/api/admin/notifications${query}`);
  }

  async getUnreadCount(): Promise<number> {
    const result = await this.requestJson<{ count: number }>('GET', '/api/admin/notifications/unread-count');
    return result.count;
  }

  async markNotificationRead(notificationId: string): Promise<void> {
    await this.requestJson<unknown>('POST', `/api/admin/notifications/${notificationId}/read`);
  }

  async markAllNotificationsRead(): Promise<number> {
    const result = await this.requestJson<{ updated: number }>('POST', '/api/admin/notifications/read-all');
    return result.updated;
  }
}

export const AdminNotificationApiService = new AdminNotificationApiServiceClass();
