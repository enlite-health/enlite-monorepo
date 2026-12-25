import type { ReguaSignalRow } from '../application/signalPorts';
import type { RecruiterSignalKind } from '../domain/types';

/**
 * Formato do sinal do recrutador no card do Kanban (`reguaSignals` de cada item de `GET /api/admin/vacancies/:id/funnel`).
 * Sem telefone, e-mail ou nome do AT (DF-25): o chip diz "Ligar"; o contato continua só no perfil do worker.
 */
export type KanbanReguaSignal = {
  id: string;
  kind: RecruiterSignalKind;
  /** ISO-8601 de quando a régua abriu o sinal. */
  createdAt: string;
};

export const toKanbanReguaSignal = (s: Pick<ReguaSignalRow, 'id' | 'kind' | 'openedAt'>): KanbanReguaSignal => ({
  id: s.id, kind: s.kind, createdAt: s.openedAt.toISOString(),
});
