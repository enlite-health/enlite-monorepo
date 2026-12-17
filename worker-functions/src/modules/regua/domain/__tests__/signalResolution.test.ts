// T061 (spec 123, DF-14): quais resoluções cada sinal do recrutador aceita. Fonte: regua_recruiter_signals (mig 620).
import { RECRUITER_SIGNAL_KINDS } from '../types';
import { SIGNAL_RESOLUTIONS, canResolve } from '../signalResolution';

describe('canResolve (sinal × resolução)', () => {
  it('"Ligação feita" (CALL_DONE) vale para os 3 sinais de ligar', () => {
    for (const kind of ['CALL_PROFILE', 'CALL_PRESCREENING', 'BLOCKED_PRESCREENING'] as const) {
      expect(canResolve(kind, 'CALL_DONE')).toBe(true);
    }
  });

  it('"Aprovar para encuadre" (APPROVED) só vale para VALIDATE_SHIFTS (S1b)', () => {
    for (const kind of RECRUITER_SIGNAL_KINDS) {
      expect(canResolve(kind, 'APPROVED')).toBe(kind === 'VALIDATE_SHIFTS');
    }
  });

  it('"Encerrar" (DISMISSED) vale para todo sinal', () => {
    for (const kind of RECRUITER_SIGNAL_KINDS) expect(canResolve(kind, 'DISMISSED')).toBe(true);
  });

  it('fora do raio e validar turnos não aceitam "Ligação feita"', () => {
    expect(canResolve('MANUAL_OUT_OF_RADIUS', 'CALL_DONE')).toBe(false);
    expect(canResolve('VALIDATE_SHIFTS', 'CALL_DONE')).toBe(false);
  });

  it('as resoluções espelham o CHECK da mig 620', () => {
    expect([...SIGNAL_RESOLUTIONS]).toEqual(['CALL_DONE', 'APPROVED', 'DISMISSED']);
  });
});
