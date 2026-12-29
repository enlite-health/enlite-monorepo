import type { Pool } from 'pg';
import { PgReguaMessageComposer, type NameTokens } from '../PgReguaMessageComposer';
import { HmacActionTokens } from '../HmacActionTokens';
import { namedVariables } from './namedVariables';
import type { ReguaInstanceRow, ReguaStepRow } from '../../application/ports';

// Spec 137, delivery 2: with two or more pending questionnaires, P0 and P_L1 say how many there are.
const NOW = new Date('2026-12-28T15:00:00Z');
const names: NameTokens = { generate: async () => 'tk_abc', resolveVariables: async (v) => Object.fromEntries(Object.keys(v).map((k) => [k, 'Ana QA'])) };
const instance = { id: 'i1', regua: 'R03_PRESCREENING', workerId: 'w1', jobPostingId: 'j1', startedAt: NOW, endedAt: null, endReason: null } as ReguaInstanceRow;

/** `registered` = slugs with an active row in message_templates, i.e. the ones the outbox can send. */
function build(pending: number | number[], registered: string[] = []) {
  const query = async (sql: string, params: unknown[]) => {
    if (sql.includes('FROM message_templates')) return { rows: registered.includes(String(params[0])) ? [{ ok: 1 }] : [] };
    if (sql.includes('FROM job_postings jp')) return { rows: [{ neighborhood: 'Palermo', city: 'CABA', case_number: 12, vacancy_number: 3 }] };
    throw new Error(`unexpected query: ${sql.slice(0, 60)}`);
  };
  const counts = [pending].flat();
  return new PgReguaMessageComposer({ query } as unknown as Pool, names, new HmacActionTokens('s3cret'), { now: () => NOW }, 'https://api.test',
    { listWorkerVacancies: async () => [] }, { pendingPrescreenings: async () => (counts.length > 1 ? counts.shift()! : counts[0]) });
}
const compose = (c: PgReguaMessageComposer, stepCode: string, medium: 'WHATSAPP' | 'EMAIL', country = 'AR') => c.compose({
  step: { id: 's1', instanceId: 'i1', stepCode, medium, variant: 'NONE', dueAt: NOW, status: 'SCHEDULED', skipReason: null, offeredSlots: null } as ReguaStepRow,
  instance, country, linkToken: 't',
});

describe('grouped text of the questionnaire reminders (spec 137)', () => {
  it.each([['P0', 'regua_p0_multi_es_ar'], ['P_L1', 'regua_p_l1_multi_es_ar']])('%s with 3 pending: the WhatsApp is the grouped one, with the count', async (code, slug) => {
    expect(namedVariables(await compose(build(3, [slug]), code, 'WHATSAPP'))).toEqual({
      medium: 'WHATSAPP', templateSlug: slug,
      variables: { nome: 'tk_abc', n_vagas: '3', codigo_vaga: '12-3', link_prescreening: 'https://app.enlite.health/vacantes/j1/prescreening' },
    });
  });

  it.each([['P0', 'Tenés 3 cuestionarios pendientes'], ['P_L1', 'Es el primero de 3 pendientes']])('%s with 3 pending: the e-mail says how many', async (code, text) => {
    expect(JSON.stringify(await compose(build(3), code, 'EMAIL'))).toContain(text);
  });

  it('an answer arriving mid-composition does not change the number: the count that chose the text is the one it shows', async () => {
    expect(JSON.stringify(await compose(build([2, 1]), 'P0', 'EMAIL'))).toContain('Tenés 2 cuestionarios pendientes');
  });

  it('one pending: the text of always', async () => {
    const c = build(1, ['regua_p0_multi_es_ar']);
    expect(await compose(c, 'P0', 'WHATSAPP')).toMatchObject({ templateSlug: 'regua_p0_es_ar' });
    expect(JSON.stringify(await compose(c, 'P0', 'EMAIL'))).not.toContain('pendientes');
  });

  it('grouped template not registered yet (Meta has not approved it): the current one goes out, the message is not lost', async () => {
    expect(await compose(build(3), 'P0', 'WHATSAPP')).toMatchObject({ templateSlug: 'regua_p0_es_ar' });
  });

  it('a step without grouped text does not change', async () => {
    expect(await compose(build(3), 'P_L4', 'WHATSAPP')).toMatchObject({ templateSlug: 'regua_p_l4_es_ar' });
  });
});
