import { REJECTION_REASON_CATEGORIES } from '../../../domain/Encuadre';
import { ALL_MOVE_REASONS } from '../../../domain/moveReason';
import { revertAutoRejectionOnPositiveVerdict } from '../prescreeningFunnel';
import { applyWithdrawnTransition, PRESCREENING_WITHDRAWN_REASON } from '../prescreeningWithdrawal';

const WORKER = '11111111-1111-4111-8111-111111111103';
const JOB = '11111111-1111-4111-8111-111111111104';
const SESSION = '11111111-1111-4111-8111-111111111102';
const STAGE_RANK: Record<string, number> = { PRE_SCREENING: 1, QUALIFIED: 5, REJECTED: 7, SELECTED: 8 };

/** Banco falso: registra o SQL normalizado; a precedência de etapa vem de uma tabela local só do teste. */
function fakeClient(lastTrail?: { new_value: string; old_value: string; changed_by: string }) {
  const calls: Array<{ sql: string; params: unknown[] }> = [];
  const query = async (sql: string, params: unknown[] = []) => {
    const s = sql.replace(/\s+/g, ' ').trim();
    calls.push({ sql: s, params });
    if (s.includes('funnel_stage_precedence($1) >')) return { rows: [{ above: (STAGE_RANK[params[0] as string] ?? -1) > 5 }] };
    if (s.startsWith('SELECT h.old_value')) return { rows: lastTrail ? [lastTrail] : [] };
    // Existe rejeição automática antiga na vaga: só o autor worker_self impede a reversão (a prova 2 não pode mascarar).
    if (s.startsWith('SELECT 1 FROM domain_events')) return { rows: [{ x: 1 }] };
    return { rows: [] };
  };
  const writes = () => calls.filter((c) => /^(UPDATE|INSERT)/.test(c.sql));
  return { query, calls, writes };
}

describe('applyWithdrawnTransition', () => {
  it('etapa anterior PRE_SCREENING: encuadre RECHAZADO com WORKER_WITHDREW, WJA REJECTED e evento de auditoria processed com source worker_withdrew', async () => {
    const c = fakeClient();
    expect(await applyWithdrawnTransition(c, WORKER, JOB, 'PRE_SCREENING', SESSION)).toBe(true);
    const encuadre = c.writes().find((w) => w.sql.startsWith('UPDATE encuadres'))!;
    expect(encuadre.sql).toContain("resultado = 'RECHAZADO'");
    expect(encuadre.sql).toContain("rejection_reason_category = 'WORKER_WITHDREW'");
    expect(c.writes().some((w) => w.sql.startsWith('UPDATE worker_job_applications') && w.sql.includes("application_funnel_stage = 'REJECTED'"))).toBe(true);
    const audit = c.writes().find((w) => w.sql.startsWith('INSERT INTO domain_events'))!;
    expect(audit.sql).toContain("'funnel_stage.rejected'");
    expect(audit.sql).toContain("'processed'");
    expect(JSON.parse(audit.params[0] as string)).toEqual({ workerId: WORKER, jobPostingId: JOB, prescreeningId: SESSION, source: 'worker_withdrew' });
  });

  it('etapa anterior REJECTED: devolve false e 0 escrita', async () => {
    const c = fakeClient();
    expect(await applyWithdrawnTransition(c, WORKER, JOB, 'REJECTED', SESSION)).toBe(false);
    expect(c.writes()).toHaveLength(0);
  });

  it('etapa anterior SELECTED (acima de QUALIFIED): devolve false e 0 escrita', async () => {
    const c = fakeClient();
    expect(await applyWithdrawnTransition(c, WORKER, JOB, 'SELECTED', SESSION)).toBe(false);
    expect(c.writes()).toHaveLength(0);
  });

  it('o UPDATE do encuadre só atinge resultado IS NULL', async () => {
    const c = fakeClient();
    await applyWithdrawnTransition(c, WORKER, JOB, null, SESSION);
    expect(c.writes().find((w) => w.sql.startsWith('UPDATE encuadres'))!.sql).toMatch(/resultado IS NULL/);
  });

  it('WORKER_WITHDREW não está em REJECTION_REASON_CATEGORIES nem em ALL_MOVE_REASONS (14 valores)', () => {
    expect(PRESCREENING_WITHDRAWN_REASON).toBe('WORKER_WITHDREW');
    expect(REJECTION_REASON_CATEGORIES as readonly string[]).not.toContain('WORKER_WITHDREW');
    expect(ALL_MOVE_REASONS).not.toContain('WORKER_WITHDREW');
    expect(ALL_MOVE_REASONS).toHaveLength(14);
  });

  it('veredito positivo não reverte rejeição de autor worker_self (revertAutoRejectionOnPositiveVerdict devolve false e 0 escrita)', async () => {
    const c = fakeClient({ new_value: 'REJECTED', old_value: 'PRE_SCREENING', changed_by: `worker_self:${WORKER}` });
    expect(await revertAutoRejectionOnPositiveVerdict(c, WORKER, JOB, 'QUALIFIED', 'REJECTED', SESSION)).toBe(false);
    expect(c.writes()).toHaveLength(0);
  });
});
