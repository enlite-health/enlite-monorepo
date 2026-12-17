import type { RecruiterSignalKind } from './types';

// Resoluções do sinal do recrutador (DF-14): espelham o CHECK de regua_recruiter_signals.resolution (mig 621).
export const SIGNAL_RESOLUTIONS = ['CALL_DONE', 'APPROVED', 'DISMISSED'] as const;
export type SignalResolution = (typeof SIGNAL_RESOLUTIONS)[number];

const CALLS: readonly RecruiterSignalKind[] = ['CALL_PROFILE', 'CALL_PRESCREENING', 'BLOCKED_PRESCREENING'];

/** "Ligação feita" fecha os sinais de ligar; "Aprovar para encuadre" é só do S1b; "Encerrar" vale para qualquer sinal. */
export function canResolve(kind: RecruiterSignalKind, resolution: SignalResolution): boolean {
  if (resolution === 'DISMISSED') return true;
  if (resolution === 'APPROVED') return kind === 'VALIDATE_SHIFTS';
  return CALLS.includes(kind);
}
