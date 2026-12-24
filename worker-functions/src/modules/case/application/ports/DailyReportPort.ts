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

/** Facts of the contracted service that the patient plan shows (spec 133 B4). `patientId` and `birthDate` never go into the response. */
export interface ServiceFacts {
  patientId: string;
  serviceCode: string;
  /** `null` = not informed; never an empty list. */
  requiredProfessions: string[] | null;
  /** `YYYY-MM-DD`. */
  birthDate: string | null;
}

/**
 * Relato como está no banco: ou em claro (linha LEGADA, anterior à 599) ou o ciphertext. A transação devolve ISTO; quem decifra é `DailyReportPort.openNarrative`,
 * FORA da transação (DC-20: KMS é rede, e a conexão do pool não pode ficar presa nele).
 */
export interface SealedNarrative {
  plain: string | null;
  encrypted: string | null;
}

/** Informe já gravado, com o relato ainda selado. `ReportContent` é a mesma forma com o relato aberto (`openNarrative`). */
export type StoredReport = Omit<ReportContent, 'narrative'> & { narrative: SealedNarrative };

/** Sinal da lista da OM como o banco o guarda: rótulo ainda cifrado (`openOmLabels` o abre, fora da transação). */
export interface SealedOmOption {
  id: string;
  position: number;
  labelEncrypted: string;
}
export type SealedOmOptionsByItem = ReadonlyMap<string, readonly SealedOmOption[]>;

export interface DailyReportTx {
  /** `workers.id` pelo uid do token; `null` = inexistente ou DISABLED. */
  workerIdByUid(uid: string): Promise<string | null>;
  guardsOf(workerId: string, today: string): Promise<GuardOccurrence[]>;
  scaleCatalog(): Promise<ScaleCatalog>;
  projectVersionsOfService(serviceId: string): Promise<ProjectVersionRef[]>;
  /** Facts by service id, in one read. */
  serviceFactsOf(serviceIds: readonly string[]): Promise<ReadonlyMap<string, ServiceFacts>>;
  projectVersionById(id: string): Promise<ProjectVersionRef | null>;
  /** Linhas do catálogo na ORDEM dos ids pedidos; id desconhecido fica de fora. */
  catalogItems(objectiveIds: readonly string[], activityIds: readonly string[]): Promise<{ objectives: ObjectiveRow[]; activities: ActivityRow[] }>;
  /**
   * Lista de sinais da OM da versão do PTI, por item (D842/DC-9), com o rótulo ainda CIFRADO: a transação não chama o KMS. Quem precisa do texto
   * (o molde que o app baixa) abre depois da transação com `DailyReportPort.openOmLabels`; a validação do PUT só confere ids (`withoutLabels`) e o KMS nem é tocado.
   */
  omOptionsOf(ptiVersionId: string): Promise<SealedOmOptionsByItem>;
  /** O informe gravado com o relato SELADO (sem KMS). */
  reportById(id: string): Promise<StoredReport | null>;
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
  /**
   * Decifra o relato lido por `reportById` (KMS) FORA de qualquer transação — par de `encryptNarrative` (DC-20). Falha do KMS → `NarrativeEncryptionError('decrypt')`.
   */
  openNarrative(sealed: SealedNarrative): Promise<string>;
  /** Decifra os rótulos da lista da OM (KMS, teto `KMS_DECRYPT_CONCURRENCY_LIMIT`) FORA de qualquer transação. Falha do KMS → `NarrativeEncryptionError('decrypt')` (503, sem rótulo no erro). */
  openOmLabels(sealed: SealedOmOptionsByItem): Promise<OmOptionsByItem>;
  run<T>(work: (tx: DailyReportTx) => Promise<T>): Promise<T>;
}

/** A mesma lista da OM sem rótulo (`label: ''`): para validar ids sem tocar o KMS. Pura. */
export function withoutLabels(sealed: SealedOmOptionsByItem): OmOptionsByItem {
  return new Map([...sealed].map(([key, options]) => [key, options.map((o) => ({ id: o.id, position: o.position, label: '' }))]));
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
