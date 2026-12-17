import type { Pool } from 'pg';
import { PgReguaMessageComposer, type NameTokens } from '../PgReguaMessageComposer';
import { HmacActionTokens } from '../HmacActionTokens';
import type { ReguaInstanceRow, ReguaStepRow } from '../../application/ports';

// Spec 123 T041: o composer só preenche variável com fonte medida; sem fonte -> null (a varredura de TODO o catálogo está em PgReguaMessageComposer.catalog.test.ts) (SKIPPED/NO_TEMPLATE), nunca `{x}` cru.
const NOW = new Date('2026-12-17T15:00:00Z');
const pool = { query: async () => ({ rows: [{ neighborhood: 'Palermo', city: 'CABA', case_number: 12, vacancy_number: 3 }] }) } as unknown as Pool;
const names: NameTokens = {
  generate: async () => 'tk_abc',
  resolveVariables: async (v) => Object.fromEntries(Object.keys(v).map((k) => [k, 'Ana <QA>'])),
};
const instance = { id: 'i1', regua: 'R01_INVITE', workerId: 'w1', jobPostingId: 'j1', startedAt: NOW, endedAt: null, endReason: null } as ReguaInstanceRow;
const step = (stepCode: string, medium: 'WHATSAPP' | 'EMAIL'): ReguaStepRow =>
  ({ id: 's1', instanceId: 'i1', stepCode, medium, variant: 'NONE', dueAt: NOW, status: 'SCHEDULED', skipReason: null, offeredSlots: null }) as ReguaStepRow;
const build = (secret = true) =>
  new PgReguaMessageComposer(pool, names, secret ? new HmacActionTokens('s3cret') : null, { now: () => NOW }, 'https://api.test', { listWorkerVacancies: async () => [] });

describe('PgReguaMessageComposer', () => {
  it('WhatsApp: nome sai como token e o código da vaga é caso-vaga', async () => {
    const msg = await build().compose({ step: step('C_E', 'WHATSAPP'), instance, country: 'AR', linkToken: null });
    expect(msg).toEqual({ medium: 'WHATSAPP', templateSlug: 'regua_c_e_es_ar', variables: { nome: 'tk_abc', codigo_vaga: '12-3' } });
  });

  it('e-mail: nome em claro escapado, link de baixa assinado e nenhuma chave `{x}` sobra', async () => {
    const msg = await build().compose({ step: step('C_E', 'EMAIL'), instance, country: 'BR', linkToken: 'x' });
    expect(msg?.medium).toBe('EMAIL');
    const { html } = msg as { html: string };
    expect(html).toContain('Ana &lt;QA&gt;');
    expect(html).toMatch(/href="https:\/\/api\.test\/regua\/acao\?t=[\w.-]+"/);
    expect(html).not.toMatch(/\{[a-z_0-9]+\}/);
  });

  it('P0: o link do pré-screening é o da vaga (DF-8)', async () => {
    const msg = await build().compose({ step: step('P0', 'WHATSAPP'), instance, country: 'AR', linkToken: null });
    expect(msg).toMatchObject({ medium: 'WHATSAPP', variables: { link_prescreening: 'https://app.enlite.health/vacantes/j1/prescreening', codigo_vaga: '12-3' } });
  });

  it('e-mail sem segredo do link -> null (não sai e-mail sem link de baixa)', async () => {
    expect(await build(false).compose({ step: step('C_E', 'EMAIL'), instance, country: 'AR', linkToken: null })).toBeNull();
  });
});
