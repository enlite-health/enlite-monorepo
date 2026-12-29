import type { Pool } from 'pg';
import { PgReguaMessageComposer, type NameTokens } from '../PgReguaMessageComposer';
import { HmacActionTokens } from '../HmacActionTokens';
import { namedVariables } from './namedVariables';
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
  new PgReguaMessageComposer(pool, names, secret ? new HmacActionTokens('s3cret') : null, { now: () => NOW }, 'https://api.test', { listWorkerVacancies: async () => [] }, { pendingPrescreenings: async () => 1 });

describe('PgReguaMessageComposer', () => {
  it('WhatsApp: nome sai como token e o código da vaga é caso-vaga', async () => {
    const msg = await build().compose({ step: step('C_E', 'WHATSAPP'), instance, country: 'AR', linkToken: null });
    expect(namedVariables(msg)).toEqual({ medium: 'WHATSAPP', templateSlug: 'regua_c_e_es_ar', variables: { nome: 'tk_abc', codigo_vaga: '12-3' } });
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
    expect(namedVariables(msg)).toMatchObject({ medium: 'WHATSAPP', variables: { link_prescreening: 'https://app.enlite.health/vacantes/j1/prescreening', codigo_vaga: '12-3' } });
  });

  it('e-mail sem segredo do link -> null (não sai e-mail sem link de baixa)', async () => {
    expect(await build(false).compose({ step: step('C_E', 'EMAIL'), instance, country: 'AR', linkToken: null })).toBeNull();
  });

  // SUP-35: a R02 é uma instância por AT (job_posting_id NULL); na variante de 1 vaga o código vem da única vaga pendente do AT.
  describe('R02 sem vaga na instância (SUP-35)', () => {
    const r02 = { ...instance, regua: 'R02_PENDING_PROFILE', jobPostingId: null } as ReguaInstanceRow;
    const withList = (list: { jobPostingId: string; title: string }[]) =>
      new PgReguaMessageComposer(pool, names, new HmacActionTokens('s3cret'), { now: () => NOW }, 'https://api.test', { listWorkerVacancies: async () => list }, { pendingPrescreenings: async () => 1 });
    const one = [{ jobPostingId: 'j1', title: '12-3' }];

    // T1B e T2 não usam {codigo_vaga} (T1B só item/seção; T2 usa lista_vagas): conferidos, já saem sem a vaga da instância.
    it.each([['T1', true], ['T1B', false], ['T2', false]] as const)('%s (1 vaga): WhatsApp e e-mail saem', async (code, usaCodigo) => {
      for (const medium of ['WHATSAPP', 'EMAIL'] as const) {
        const msg = await withList(one).compose({ step: step(code, medium), instance: r02, country: 'AR', linkToken: null });
        expect(msg).not.toBeNull();
        if (usaCodigo) expect(JSON.stringify(msg)).toContain('12-3');
      }
    });

    it('2 vagas pendentes na variante de 1 vaga: ambíguo, não sai (nunca escolhe uma vaga ao acaso)', async () => {
      const two = [...one, { jobPostingId: 'j2', title: '14-1' }];
      expect(await withList(two).compose({ step: step('T1', 'WHATSAPP'), instance: r02, country: 'AR', linkToken: null })).toBeNull();
    });
  });
});
