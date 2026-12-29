import type { Pool } from 'pg';
import { PgReguaMessageComposer, type NameTokens } from '../PgReguaMessageComposer';
import { HmacActionTokens } from '../HmacActionTokens';
import { namedVariables } from './namedVariables';
import { TEMPLATES } from '../templates/reguaTemplateCatalog';
import type { ReguaInstanceRow, ReguaStepRow, WorkerVacancyRow } from '../../application/ports';

// Spec 123 T041b (SUP-32): TODO slug do catálogo precisa de fonte para TODA variável dele. Fixture inventada (sobrenome " QA").
const NOW = new Date('2026-12-17T15:00:00Z');
const SLOTS = [new Date('2026-12-18T13:00:00Z'), new Date('2026-12-19T14:30:00Z'), new Date('2026-12-21T12:00:00Z')]; // BA = -03
const VAR_ANY = /\{([a-z_0-9]+)\}/g;

type Rows = { vacancy: Record<string, unknown> | null; encuadre: Record<string, unknown> | null; missing: string[] };
const VACANCY = {
  neighborhood: 'Palermo', city: 'CABA', case_number: 12, vacancy_number: 3, assignee: 'Rita Recrutadora QA', service_code: 'AT',
  start_date: '01/02/2027', timezone: 'America/Argentina/Buenos_Aires',
  schedule: [
    { dayOfWeek: 1, startTime: '08:00', endTime: '14:00' }, { dayOfWeek: 3, startTime: '08:00', endTime: '14:00' }, { dayOfWeek: 6, startTime: '09:00', endTime: '13:00' },
  ],
};
const ENCUADRE = { starts_at: new Date('2026-12-20T13:30:00Z'), meet_link: 'https://meet.google.com/qa-fake-meet' }; // BA 10:30

function fakePool(rows: Rows): Pool {
  const query = async (sql: string) => {
    if (sql.includes('FROM job_postings jp')) return { rows: rows.vacancy ? [rows.vacancy] : [] };
    if (sql.includes('FROM enquadre_events')) return { rows: rows.encuadre ? [rows.encuadre] : [] };
    if (sql.includes('LEFT JOIN worker_documents')) {
      return { rows: [{ profession: 'AT', docs: Object.fromEntries(['identity_document_url', 'criminal_record_url', 'resume_cv_url', 'at_certificate_url'].map((c) => [c, rows.missing.includes(c) ? null : 'x'])) }] };
    }
    throw new Error(`query inesperada: ${sql.slice(0, 60)}`);
  };
  return { query } as unknown as Pool;
}
const names: NameTokens = {
  generate: async () => 'tk_abc',
  resolveVariables: async (v) => Object.fromEntries(Object.keys(v).map((k) => [k, 'Ana QA'])),
};
const VACANCIES: WorkerVacancyRow[] = [{ jobPostingId: 'j1', title: '12-3' }, { jobPostingId: 'j2', title: '14-1' }];
const build = (rows: Partial<Rows> = {}) =>
  new PgReguaMessageComposer(
    fakePool({ vacancy: VACANCY, encuadre: ENCUADRE, missing: ['criminal_record_url', 'resume_cv_url'], ...rows }),
    names, new HmacActionTokens('s3cret'), { now: () => NOW }, 'https://api.test', { listWorkerVacancies: async () => VACANCIES }, { pendingPrescreenings: async () => 1 },
  );
const instance = { id: 'i1', regua: 'R01_INVITE', workerId: 'w1', jobPostingId: 'j1', startedAt: NOW, endedAt: null, endReason: null } as ReguaInstanceRow;
const step = (stepCode: string, medium: string, variant = 'NONE'): ReguaStepRow =>
  ({ id: 's1', instanceId: 'i1', stepCode, medium, variant, dueAt: NOW, status: 'SCHEDULED', skipReason: null, offeredSlots: SLOTS }) as ReguaStepRow;
const varsOf = (text: string): string[] => [...new Set([...text.matchAll(VAR_ANY)].map((m) => m[1]))];

describe('PgReguaMessageComposer — fonte para TODA variável do catálogo (T041b)', () => {
  it('percorre todo template do catálogo e devolve valor não-nulo para cada variável dele', async () => {
    expect(TEMPLATES.length).toBeGreaterThan(100); // 0 templates não é verde
    const composer = build();
    const nulls: string[] = [];
    let checked = 0;
    for (const t of TEMPLATES) {
      const country = t.language === 'es-AR' ? 'AR' : 'BR';
      const msg = await composer.compose({ step: step(t.stepCode, t.medium, t.variant), instance, country, linkToken: 't' });
      const label = `${t.stepCode}/${t.medium}/${t.variant}/${t.language}`;
      if (!msg) { nulls.push(label); continue; }
      if (msg.medium === 'WHATSAPP' && t.medium === 'WHATSAPP') {
        expect(Object.keys(namedVariables(msg).variables).sort()).toEqual(varsOf(t.body).sort());
        for (const [k, v] of Object.entries(namedVariables(msg).variables)) expect([label, k, v.trim() === '' || v.includes('{')]).toEqual([label, k, false]);
      } else if (msg.medium === 'EMAIL') {
        expect([label, /\{[a-z_0-9]+\}/.test(`${msg.subject}${msg.html}`)]).toEqual([label, false]);
      }
      checked++;
    }
    expect(nulls).toEqual([]);
    expect(checked).toBe(TEMPLATES.length);
  });

  it('formata cada variável no idioma do prestador (pt-BR e es-AR)', async () => {
    const pt = await build().compose({ step: step('S2', 'WHATSAPP'), instance, country: 'BR', linkToken: null });
    expect(namedVariables(pt)).toMatchObject({ medium: 'WHATSAPP', variables: { codigo_caso: '12', duracao: '60', data_1: '18/12', hora_1: '10:00', dia_1: 'Sexta-feira', hora_2: '11:30', data_3: '21/12', dia_3: 'Segunda-feira' } });
    const es = await build().compose({ step: step('S2', 'WHATSAPP'), instance, country: 'AR', linkToken: null });
    expect(namedVariables(es)).toMatchObject({ variables: { dia_1: 'Viernes', dia_3: 'Lunes' } });
    const c0pt = await build().compose({ step: step('C0', 'WHATSAPP', 'A'), instance, country: 'BR', linkToken: null });
    expect(namedVariables(c0pt)).toMatchObject({ variables: { tipo_servico: 'Acompanhante Terapêutico', turnos: 'Seg, Qua 08:00-14:00; Sáb 09:00-13:00', data_inicio: '01/02/2027', localidade: 'Palermo' } });
    const c0es = await build().compose({ step: step('C0', 'WHATSAPP', 'A'), instance, country: 'AR', linkToken: null });
    expect(namedVariables(c0es)).toMatchObject({ variables: { tipo_servico: 'Acompañante Terapéutico', turnos: 'Lun, Mié 08:00-14:00; Sáb 09:00-13:00' } });
  });

  it('encuadre: data, hora e link do Meet vêm do evento do prestador', async () => {
    const s3 = await build().compose({ step: step('S3', 'WHATSAPP'), instance, country: 'AR', linkToken: null });
    expect(namedVariables(s3)).toMatchObject({ variables: { data: '20/12', hora: '10:30', link_meet: 'https://meet.google.com/qa-fake-meet', codigo_caso: '12' } });
  });

  it('R02: item pendente em palavras do prestador, seção, lista de vagas e recrutador', async () => {
    const t1 = await build().compose({ step: step('T1', 'WHATSAPP', 'MULTI'), instance, country: 'BR', linkToken: null });
    expect(namedVariables(t1)).toMatchObject({ variables: { item_pendente: 'antecedentes criminais, currículo', secao: 'Documentos', n_vagas: '2', lista_vagas: '12-3, 14-1' } });
    const t2 = await build().compose({ step: step('T2', 'WHATSAPP'), instance, country: 'AR', linkToken: null });
    expect(namedVariables(t2)).toMatchObject({ variables: { nome_recrutador: 'Rita Recrutadora QA' } });
  });

  it('SUP-20: vaga sem assignee -> T2 assinado pela equipe, no idioma do prestador', async () => {
    const rows = { vacancy: { ...VACANCY, assignee: null } };
    const pt = await build(rows).compose({ step: step('T2', 'WHATSAPP'), instance, country: 'BR', linkToken: null });
    expect(namedVariables(pt)).toMatchObject({ variables: { nome_recrutador: 'equipe de recrutamento' } });
    const es = await build(rows).compose({ step: step('T2', 'WHATSAPP'), instance, country: 'AR', linkToken: null });
    expect(namedVariables(es)).toMatchObject({ variables: { nome_recrutador: 'equipo de reclutamiento' } });
  });

  it('sem fonte (DF: nunca sai buraco): horário vazio, sem evento ou sem pendência -> null', async () => {
    const c0 = step('C0', 'WHATSAPP', 'A');
    expect(await build({ vacancy: { ...VACANCY, schedule: null } }).compose({ step: c0, instance, country: 'AR', linkToken: null })).toBeNull();
    expect(await build({ vacancy: { ...VACANCY, service_code: null } }).compose({ step: c0, instance, country: 'AR', linkToken: null })).toBeNull();
    expect(await build({ encuadre: null }).compose({ step: step('S3', 'WHATSAPP'), instance, country: 'AR', linkToken: null })).toBeNull();
    expect(await build({ missing: [] }).compose({ step: step('T1B', 'WHATSAPP'), instance, country: 'AR', linkToken: null })).toBeNull();
    const semSlots = { ...step('S2', 'WHATSAPP'), offeredSlots: null } as ReguaStepRow;
    expect(await build().compose({ step: semSlots, instance, country: 'AR', linkToken: null })).toBeNull();
  });
});
