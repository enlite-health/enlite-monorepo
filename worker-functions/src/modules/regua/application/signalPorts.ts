// Portas dos sinais do recrutador no Kanban (spec 123 DF-14, T061). Só tipos do domínio.
import type { RecruiterSignalKind } from '../domain/types';
import type { SignalResolution } from '../domain/signalResolution';

export type { SignalResolution } from '../domain/signalResolution';

export type ReguaSignalRow = {
  id: string;
  instanceId: string;
  workerId: string;
  /** Da instância: null no sinal da R02 (cadastro pendente é por AT, não por vaga). */
  jobPostingId: string | null;
  kind: RecruiterSignalKind;
  openedAt: Date;
  resolvedAt: Date | null;
};

export interface ReguaSignalStore {
  /** Sinais ABERTOS que aparecem no Kanban da vaga: os da vaga e os da R02 dos ATs que postularam nela. */
  listOpenForVacancy(jobPostingId: string): Promise<ReguaSignalRow[]>;
  /** null = o sinal não existe ou não é desta vaga (mesma regra de visibilidade da lista). Devolve também o já resolvido. */
  findForVacancy(signalId: string, jobPostingId: string): Promise<ReguaSignalRow | null>;
  /** Fecha o sinal só se ainda aberto; false = outro pedido chegou antes. */
  resolve(signalId: string, resolution: SignalResolution, at: Date): Promise<boolean>;
  /** Desfaz o `resolve` (o efeito na régua falhou): o sinal volta a aparecer. */
  reopen(signalId: string): Promise<void>;
}
