/**
 * STATUS_CHANGED do Talentum (mudança manual de status no painel; o status novo vem em `response.statusLabel`).
 * Regra de decisão com fake de client; o SQL real é provado nos e2e. Dados sintéticos, sem PII.
 *  (a) o schema aceita o subtype, rótulo livre e `eventId`/`occurredAt`;
 *  (b) QUALIFIED sobre rejeição AUTOMÁTICA → etapa QUALIFIED, manual (ator `talentum:manual`), reverte;
 *  (c) rótulo fora do mapeamento (COMPLETED_NO_ANALYSIS) → não muda etapa nem espelho;
 *  (d) QUALIFIED sobre rejeição HUMANA → não reverte (HUMAN_CONFLICT).
 */
import { TalentumPrescreeningPayloadSchema } from '../../../integration/interfaces/webhooks/validators/talentumPrescreeningSchema';
import {
  deriveFunnelStage, detectManualChange, evaluateFunnelGuard, mirrorStatusFor, revertAutoRejectionOnPositiveVerdict,
} from '../talentumFunnel';

const envelope = (statusLabel: string, extra: Record<string, unknown> = {}) => ({
  action: 'PRESCREENING_RESPONSE',
  subtype: 'STATUS_CHANGED',
  eventId: '3f2b8c1e-5d4a-4e6f-9a1b-0c2d3e4f5a6b',
  occurredAt: '2026-11-30T12:00:00.000Z',
  data: {
    prescreening: { id: 'ps-1', name: 'Caso sintetico' },
    profile: { id: 'pf-1', firstName: 'Ana', lastName: 'Teste', email: 'ana@example.com', phoneNumber: '+5491100000000' },
    response: { id: 'r-1', state: [{ questionId: 'q1', question: 'P?', answer: 'R' }], statusLabel },
  },
  ...extra,
});

describe('(a) schema', () => {
  it.each(['QUALIFIED', 'COMPLETED_NO_ANALYSIS'])('aceita STATUS_CHANGED com label %s e eventId/occurredAt', (label) => {
    const r = TalentumPrescreeningPayloadSchema.safeParse(envelope(label));
    expect(r.success).toBe(true);
  });
});

describe('(b) QUALIFIED sobre rejeição automática', () => {
  const payload = { subtype: 'STATUS_CHANGED', data: { response: { statusLabel: 'QUALIFIED' } } };

  it('etapa QUALIFIED, evento manual e espelho QUALIFIED', () => {
    expect(deriveFunnelStage('STATUS_CHANGED', 'QUALIFIED')).toBe('QUALIFIED');
    expect(detectManualChange(payload, 'NOT_QUALIFIED')).toBe(true);
    expect(detectManualChange(payload, null)).toBe(true);
    expect(mirrorStatusFor('STATUS_CHANGED', 'QUALIFIED')).toBe('QUALIFIED');
  });

  it('última linha da trilha automática: o guard libera e a rejeição automática é revertida', async () => {
    const calls: string[] = [];
    const db = {
      query: jest.fn(async (sql: string) => {
        calls.push(sql);
        if (sql.includes('worker_job_application_stage_history')) return { rows: [{ new_value: 'REJECTED', changed_by: null }] };
        if (sql.includes("'auto_not_qualified'")) return { rows: [{ '?column?': 1 }] };
        return { rows: [] };
      }),
    };
    expect(await evaluateFunnelGuard(db, 'w', 'j', true, 'QUALIFIED')).toBeNull();
    expect(await revertAutoRejectionOnPositiveVerdict(db, 'w', 'j', 'QUALIFIED', 'REJECTED', 'p')).toBe(true);
    expect(calls.some((s) => s.includes('UPDATE worker_job_applications'))).toBe(true);
  });
});

describe('(c) rótulo fora do mapeamento não mexe em nada', () => {
  it('etapa = sentinela ANALYZED (pula o WJA) e espelho = INITIATED (precedência 0, nunca sobrescreve)', () => {
    expect(deriveFunnelStage('STATUS_CHANGED', 'COMPLETED_NO_ANALYSIS')).toBe('ANALYZED');
    expect(deriveFunnelStage('STATUS_CHANGED', undefined)).toBe('ANALYZED');
    expect(mirrorStatusFor('STATUS_CHANGED', 'COMPLETED_NO_ANALYSIS')).toBe('INITIATED');
    expect(mirrorStatusFor('STATUS_CHANGED', undefined)).toBe('INITIATED');
  });
  it('rótulo que o CHECK aceita mas não é veredito (COMPLETED) grava no espelho e não mexe na etapa', () => {
    expect(mirrorStatusFor('STATUS_CHANGED', 'COMPLETED')).toBe('COMPLETED');
    expect(deriveFunnelStage('STATUS_CHANGED', 'COMPLETED')).toBe('ANALYZED');
  });
  it('ANALYZED com label desconhecido ("Entrevista"): sentinela na etapa e INITIATED no espelho', () => {
    expect(deriveFunnelStage('ANALYZED', 'Entrevista')).toBe('ANALYZED');
    expect(mirrorStatusFor('ANALYZED', 'Entrevista')).toBe('INITIATED');
  });
  it('ANALYZED com labels conhecidos segue como antes', () => {
    for (const l of ['QUALIFIED', 'NOT_QUALIFIED', 'IN_DOUBT', 'EXPIRED']) {
      expect(deriveFunnelStage('ANALYZED', l)).toBe(l);
      expect(mirrorStatusFor('ANALYZED', l)).toBe(l);
    }
    expect(mirrorStatusFor('ANALYZED', undefined)).toBe('ANALYZED');
  });
  it('subtypes antigos seguem iguais', () => {
    expect(mirrorStatusFor('ANALYZED', 'IN_DOUBT')).toBe('IN_DOUBT');
    expect(mirrorStatusFor('COMPLETED', undefined)).toBe('COMPLETED');
    expect(deriveFunnelStage('ANALYZED', 'PENDING')).toBe('ANALYZED');
  });
});

describe('(d) rejeição HUMANA nunca é revertida', () => {
  it('guard devolve HUMAN_CONFLICT quando a última linha é de uid nosso', async () => {
    const db = { query: jest.fn(async () => ({ rows: [{ changed_by: 'staff:uid-1' }] })) };
    expect(await evaluateFunnelGuard(db, 'w', 'j', true, 'QUALIFIED')).toBe('HUMAN_CONFLICT');
  });
  it('revert sozinho também recusa: última linha humana', async () => {
    const calls: string[] = [];
    const db = {
      query: jest.fn(async (sql: string) => {
        calls.push(sql);
        if (sql.includes('worker_job_application_stage_history')) return { rows: [{ new_value: 'REJECTED', changed_by: 'staff:uid-1' }] };
        return { rows: [] };
      }),
    };
    expect(await revertAutoRejectionOnPositiveVerdict(db, 'w', 'j', 'QUALIFIED', 'REJECTED', 'p')).toBe(false);
    expect(calls.some((s) => /^\s*(UPDATE|INSERT)/.test(s))).toBe(false);
  });
});
