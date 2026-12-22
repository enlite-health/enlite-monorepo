/**
 * prescreeningSessionSql — o fragmento "sessão MAIS RECENTE do par (prestador, vaga)" num lugar só.
 * Alimenta o Kanban (svs do WJAFunnelController) e o feed do prestador (`prescreening_completed`). O resultado
 * contra banco real está em tests/e2e/feed-prescreening-completed.integration.test.ts. Ids sintéticos.
 */
import { latestPrescreeningSessionIdSql, latestPrescreeningSessionCompletedSql } from '../prescreeningSessionSql';

describe('prescreeningSessionSql', () => {
  it('a sessão mais recente é do PAR, ordenada por occurred_at e received_at (desempate), uma só', () => {
    const sql = latestPrescreeningSessionIdSql('$2', 'jp.id');
    expect(sql).toContain('r2.worker_id = $2 AND r2.job_posting_id = jp.id');
    expect(sql).toContain('ORDER BY r2.occurred_at DESC, r2.received_at DESC LIMIT 1');
  });

  it('completed = algum recibo COMPLETED NA sessão mais recente; sem sessão = false (nunca null)', () => {
    const sql = latestPrescreeningSessionCompletedSql('$2', 'jp.id');
    expect(sql).toContain("bool_or(r.event_type = 'COMPLETED')");
    expect(sql).toContain(`r.session_id = ${latestPrescreeningSessionIdSql('$2', 'jp.id')}`);
    expect(sql).toMatch(/^COALESCE\(.*, false\)$/s);
  });
});
