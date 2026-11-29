/**
 * Porta do informe da guarda (spec 092, F2). O use case fala com ESTA interface; o adapter Postgres (`PgDailyReportRepository`) a
 * implementa dentro de UMA transação com o contexto do ator (`withActorContext`: conexão crua daria 500 em prd por RLS).
 *
 * A guarda do prestador vem da expansão do itinerário (DC-10, F-5): `guardsOf` reaproveita `readWorkerWindow`; nada de regra reescrita.
 */
import type { ProjectVersionInForce } from '../../domain/TherapeuticProjectVigencia';
import type { ActivityRow, ObjectiveRow, OmOptionsByItem, ReportContent, ScaleCatalog } from '../../domain/DailyReport';

/** Uma ocorrência (guarda) do prestador, já resolvida do `occurrenceId` virtual. */
export interface GuardOccurrence {
  occurrenceId: string;
  slotId: string;
  /** Serviço contratado da faixa (slot → serviço). */
  serviceId: string;
  /** Data civil `YYYY-MM-DD`. */
  onDate: string;
  endsAt: Date;
}

/** Versão do PTI com os ids que o molde precisa (lista plana, derivada do formato por diagnóstico — DD-8). */
export interface ProjectVersionRef extends ProjectVersionInForce {
  objectiveIds: readonly string[];
  activityIds: readonly string[];
}

export interface DailyReportTx {
  /** `workers.id` pelo uid do token; `null` = inexistente ou DISABLED. */
  workerIdByUid(uid: string): Promise<string | null>;
  guardsOf(workerId: string, today: string): Promise<GuardOccurrence[]>;
  scaleCatalog(): Promise<ScaleCatalog>;
  projectVersionsOfService(serviceId: string): Promise<ProjectVersionRef[]>;
  projectVersionById(id: string): Promise<ProjectVersionRef | null>;
  /** Linhas do catálogo na ORDEM dos ids pedidos; id desconhecido fica de fora. */
  catalogItems(objectiveIds: readonly string[], activityIds: readonly string[]): Promise<{ objectives: ObjectiveRow[]; activities: ActivityRow[] }>;
  /**
   * Lista de sinais da OM da versão do PTI, por item (D842/DC-9). `withLabels = true` DECIFRA os rótulos (KMS, teto de concorrência) — só o molde que o app
   * baixa precisa deles; a validação do PUT só confere ids (`withLabels = false` devolve `label: ''` e NÃO toca o KMS: KMS fora não derruba o envio).
   * Falha do KMS → `NarrativeEncryptionError('decrypt')` (503, sem rótulo no erro).
   */
  omOptionsOf(ptiVersionId: string, withLabels: boolean): Promise<OmOptionsByItem>;
  reportById(id: string): Promise<ReportContent | null>;
  reportIdOfGuard(workerId: string, slotId: string, onDate: string): Promise<string | null>;
  /**
   * Lança `DuplicateReportError` na corrida (UNIQUE da guarda ou do id). Nunca ecoa o conteúdo.
   * `narrativeEncrypted` é o relato JÁ cifrado por `DailyReportPort.encryptNarrative`, fora de qualquer transação (DC-20): a transação só insere ciphertext.
   */
  insertReport(id: string, content: ReportContent, narrativeEncrypted: string): Promise<void>;
}

export interface DailyReportPort {
  /**
   * Cifra o relato (KMS, chamada de rede) FORA de qualquer transação: segurar conexão do pool durante o KMS esgotaria o pool (DB_POOL_MAX=5).
   * Lança `NarrativeEncryptionError('encrypt')` se o KMS falhar ou devolver `null`; o texto nunca é gravado em claro como plano B. Único caminho de cifra do relato.
   */
  encryptNarrative(narrative: string): Promise<string>;
  run<T>(work: (tx: DailyReportTx) => Promise<T>): Promise<T>;
}

/** Corrida de dois PUTs: o UNIQUE pegou o segundo. O use case relê e decide 200/409. */
export class DuplicateReportError extends Error {
  constructor() {
    super('duplicate_report');
    this.name = 'DuplicateReportError';
  }
}

/**
 * O KMS não cifrou (`encrypt` devolveu `null`/lançou) ou não decifrou o relato ou um rótulo da lista da OM (DC-10). Erro TIPADO e SEM texto: o relato nunca entra na mensagem.
 * É falha de UPSTREAM (retentável): a borda HTTP a reduz a 503, nunca a 500, e o relato nunca é gravado em claro como "plano B".
 */
export class NarrativeEncryptionError extends Error {
  constructor(readonly operation: 'encrypt' | 'decrypt') {
    super(`narrative_${operation}_failed`);
    this.name = 'NarrativeEncryptionError';
  }
}
