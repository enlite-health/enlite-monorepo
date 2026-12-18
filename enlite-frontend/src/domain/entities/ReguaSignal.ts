/**
 * Sinal do recrutador da régua de comunicação (spec 123, DF-14): tarefa aberta no card do Kanban.
 * Os kinds espelham RECRUITER_SIGNAL_KINDS do worker-functions (regua/domain/types.ts) e o CHECK da
 * migration 620. O sinal não carrega contato (DF-25): o telefone continua só pelo perfil do worker.
 */
export const REGUA_SIGNAL_KINDS = [
  'CALL_PROFILE',
  'CALL_PRESCREENING',
  'BLOCKED_PRESCREENING',
  'VALIDATE_SHIFTS',
  'MANUAL_OUT_OF_RADIUS',
] as const;
export type ReguaSignalKind = (typeof REGUA_SIGNAL_KINDS)[number];

export type ReguaSignalResolution = 'CALL_DONE' | 'APPROVED' | 'DISMISSED';

export interface ReguaSignal {
  id: string;
  kind: ReguaSignalKind;
}

/** Ações do card por kind (DF-14): só ligação tem "Ligação feita"; só validar horários tem "Aprovar para encuadre". */
export const REGUA_SIGNAL_ACTIONS: Record<ReguaSignalKind, readonly ReguaSignalResolution[]> = {
  CALL_PROFILE: ['CALL_DONE', 'DISMISSED'],
  CALL_PRESCREENING: ['CALL_DONE', 'DISMISSED'],
  BLOCKED_PRESCREENING: ['DISMISSED'],
  VALIDATE_SHIFTS: ['APPROVED', 'DISMISSED'],
  MANUAL_OUT_OF_RADIUS: ['DISMISSED'],
};
