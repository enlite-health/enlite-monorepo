import {
  APPLICATION_CREATED_EVENT,
  STEP_STATUSES,
  VACANCY_CLOSED_EVENT,
  MEDIUMS,
  VARIANTS,
  REGUA_KINDS,
  RECRUITER_SIGNAL_KINDS,
  STEP_CODES,
} from '../types';

describe('regua domain types', () => {
  it('nomes dos 2 eventos novos (spec 123 §9.2)', () => {
    expect(APPLICATION_CREATED_EVENT).toBe('application.created');
    expect(VACANCY_CLOSED_EVENT).toBe('vacancy.closed');
  });

  it('enums espelham os CHECKs do schema (§9.2)', () => {
    expect([...MEDIUMS]).toEqual(['WHATSAPP', 'EMAIL', 'TIMER']); // SUP-22
    expect([...STEP_STATUSES]).toEqual(['SCHEDULED', 'QUEUED', 'SKIPPED', 'CANCELLED', 'FIRED']);
    expect([...VARIANTS]).toEqual(['NONE', 'A', 'B', 'URGENT', 'MULTI']);
    expect([...REGUA_KINDS]).toEqual(['R01_INVITE', 'R02_PENDING_PROFILE', 'R03_PRESCREENING', 'R04_ENCUADRE']);
    expect([...RECRUITER_SIGNAL_KINDS]).toEqual([
      'CALL_PROFILE', 'CALL_PRESCREENING', 'BLOCKED_PRESCREENING', 'VALIDATE_SHIFTS', 'MANUAL_OUT_OF_RADIUS',
    ]);
  });

  it('StepCode sem repetição e inclui os passos nomeados na fonte', () => {
    expect(new Set(STEP_CODES).size).toBe(STEP_CODES.length);
    expect(STEP_CODES).toEqual(expect.arrayContaining(['C0', 'C_L1', 'C_L2', 'C_E', 'P_L3', 'S4B']));
  });
});
