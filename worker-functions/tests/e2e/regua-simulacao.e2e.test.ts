/**
 * regua-simulacao.e2e.test.ts — SIMULAÇÃO ponta a ponta da régua de comunicação (spec 123), banco REAL + API REAL (stack `regua123`).
 * Não é teste de regressão: percorre cada fluxo, grava a linha do tempo (passo, meio, due_at, template, texto) e compara com a fonte
 * (`tests/fixtures/regua-fonte.md`, cópia byte a byte de specs/123-regua-de-comunicacao/fonte/) + SUP-39/SUP-40. Escreve o relatório em
 * `SIM_OUT` (markdown). Nenhum `expect` de conteúdo: divergência vira linha ❌ no relatório, o teste segue.
 *
 * O TEMPO: o relógio da API é o real (nada de injetar relógio em código de produção). T0 = `started_at` da instância; os `due_at` gravados
 * são conferidos contra um ORÁCULO próprio (janela 8–21 h e "4 h úteis" por caminhada minuto a minuto, sem ReguaClock). "O tempo chegou"
 * = puxar o due_at para o passado e chamar a rota `fire` (a que a Cloud Task chamaria). O fuso da vaga (`job_postings.timezone`) é
 * escolhido para cada cenário pela hora local de AGORA (dia, noite, fim de tarde), já que a janela é por fuso da vaga (DF-10).
 *
 * Side-effects: ZERO envio real. WhatsApp = linha em `messaging_outbox` (OutboxProcessor não roda; api.twilio.com → 127.0.0.1);
 * e-mail = SinkReguaEmailSender (NODE_ENV=test). O corpo do e-mail é recomposto EM PROCESSO pelo mesmo PgReguaMessageComposer, no mesmo
 * banco, logo após o disparo (o sink descarta o html); só o `{nome}` do e-mail vem de um dublê que lê o mesmo passthrough de KMS da stack.
 * Massa sintética (María/Ficticia QA, @example.test, coordenadas no oceano).
 * Rodar: API_URL=http://localhost:8089 DATABASE_URL='postgresql://enlite_admin:enlite_password@[::1]:5434/enlite_e2e' SIM_OUT=<arquivo.md>
 *        npx jest --config jest.config.e2e.js tests/e2e/regua-simulacao.e2e.test.ts
 */
import { randomUUID } from 'crypto';
import * as fs from 'fs';
import { Pool } from 'pg';
import { DateTime } from 'luxon';
import { createApiClient, getMockToken, waitForBackend } from './helpers';
import { completeWorkerProfile, cleanWorkerProfile } from './helpers/aptoWorkerFixture';
import { insertInterviewHost, deleteInterviewHosts } from './helpers/interviewHostFixture';
import { abVariant } from '../../src/modules/regua/domain/abVariant';
import { TEMPLATES, textStepOf } from '../../src/modules/regua/infrastructure/templates/reguaTemplateCatalog';
import { parseFonte, aplicaSup40 } from '../../src/modules/regua/infrastructure/templates/__tests__/fonteParser';
import { PgReguaMessageComposer } from '../../src/modules/regua/infrastructure/PgReguaMessageComposer';
import { PgReguaRepository } from '../../src/modules/regua/infrastructure/PgReguaRepository';
import { PgReguaFactsReader } from '../../src/modules/regua/infrastructure/PgReguaFactsReader';
import { HmacActionTokens } from '../../src/modules/regua/infrastructure/HmacActionTokens';
import { HandleReguaEventUseCase } from '../../src/modules/regua/application/HandleReguaEventUseCase';
import { createReguaPresenceHandler } from '../../src/shared/events/handlers/ReguaPresenceHandler';
import { EnquadrePresenceService } from '../../src/modules/matching/application/EnquadrePresenceService';
import { FakeMeetConference } from '../../src/modules/matching/infrastructure/doubles/FakeMeetConference';
import { capturingLogger } from '../../src/modules/matching/infrastructure/doubles/admissionTestKit';
import { vacancyPublicUrl } from '../../src/shared/utils/vacancyUrls';

const RAW = process.env.DATABASE_URL;
if (!RAW || !RAW.includes('[::1]:5434/enlite_e2e')) throw new Error('DATABASE_URL tem de ser postgresql://enlite_admin:enlite_password@[::1]:5434/enlite_e2e');
function nodePgUrl(raw: string): string {
  const u = new URL(raw);
  const host = u.hostname.replace(/^\[|\]$/g, '');
  return `${u.protocol}//${u.username}:${u.password}@${u.pathname}?host=${encodeURIComponent(host)}&port=${u.port}`;
}
const DATABASE_URL = nodePgUrl(RAW);
process.env.DATABASE_URL = DATABASE_URL;
const OUT = process.env.SIM_OUT || '/tmp/simulacao-fluxos.md';
const SECRET = { headers: { 'X-Internal-Secret': process.env.INTERNAL_TOKEN_SECRET || 'test-secret-for-e2e-only' } };
const FORM = { headers: { 'Content-Type': 'application/x-www-form-urlencoded' } };
const LINK_SECRET = 'test-only-regua-e2e'; // REGUA_LINK_HMAC_SECRET do docker-compose.test.yml
const RUN = Date.now().toString(36);
const TAG = `regua123-sim-${RUN}`;
const HOST_EMAIL = `recrutadora.sim.${RUN}@example.test`;
const MIN = 60_000;
const HOUR = 60 * MIN;
const KM = 111.195;
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64');
const enc = (s: string) => Buffer.from(s, 'utf8').toString('base64');
type Lang = 'pt-BR' | 'es-AR';

// ---------------- oráculo de tempo (independente do ReguaClock) ----------------
const hourIn = (tz: string, at: Date) => DateTime.fromJSDate(at, { zone: tz }).hour;
function windowNext(at: Date, tz: string): Date {
  const t = DateTime.fromJSDate(at, { zone: tz });
  if (t.hour < 8) return t.set({ hour: 8, minute: 0, second: 0, millisecond: 0 }).toJSDate();
  if (t.hour >= 21) return t.plus({ days: 1 }).set({ hour: 8, minute: 0, second: 0, millisecond: 0 }).toJSDate();
  return at;
}
/** "N min úteis": caminha minuto a minuto e conta só os minutos que começam dentro de 8–21 h do fuso. */
function businessAfter(start: Date, minutes: number, tz: string): Date {
  let t = +windowNext(start, tz);
  for (let n = 0; n < minutes; t += MIN) if (hourIn(tz, new Date(t)) >= 8 && hourIn(tz, new Date(t)) < 21) n++;
  // o minuto final que fecha a conta pode ser 21:00 em ponto; se caiu fora da janela por avanço, a caminhada já pulou a noite
  return new Date(t);
}
const fmtLocal = (d: Date, tz: string) => DateTime.fromJSDate(d, { zone: tz }).setLocale('es').toFormat('ccc dd/LL HH:mm');
function fmtOffset(ms: number): string {
  let m = Math.round(Math.abs(ms) / MIN);
  const sign = ms < 0 && m > 0 ? '−' : '+';
  const d = Math.floor(m / 1440); m -= d * 1440;
  const h = Math.floor(m / 60); m -= h * 60;
  return `${sign}${d ? `${d} d ` : ''}${h ? `${h} h ` : ''}${m || (!d && !h) ? `${m} min` : ''}`.trim();
}

const ZONES = ['Pacific/Kiritimati', 'Pacific/Tongatapu', 'Pacific/Auckland', 'Australia/Sydney', 'Asia/Tokyo', 'Asia/Shanghai', 'Asia/Kolkata',
  'Asia/Dubai', 'Europe/Moscow', 'Europe/Berlin', 'Europe/London', 'Atlantic/Azores', 'America/Noronha', 'America/Argentina/Buenos_Aires',
  'America/Sao_Paulo', 'America/New_York', 'America/Chicago', 'America/Denver', 'America/Los_Angeles', 'America/Anchorage', 'Pacific/Honolulu', 'Pacific/Pago_Pago'];
function pickZone(pred: (h: number, weekday: number) => boolean, prefer?: (weekday: number) => boolean): string {
  const now = new Date();
  const ok = ZONES.filter((z) => { const t = DateTime.fromJSDate(now, { zone: z }); return pred(t.hour + t.minute / 60, t.weekday); });
  const pref = prefer ? ok.find((z) => prefer(DateTime.fromJSDate(now, { zone: z }).weekday)) : undefined;
  if (!ok.length) return ''; // sem fuso com essa hora agora: o cenário vira "não simulado"
  return pref ?? (ok.includes('America/Argentina/Buenos_Aires') ? 'America/Argentina/Buenos_Aires' : ok[0]);
}
const DAY_TZ = pickZone((h) => h >= 10 && h <= 16.5);
const EVENING_TZ = pickZone((h) => h >= 18.5 && h < 20.75, (wd) => wd === 5); // 19–20:30, de preferência sexta (atravessa noite + fim de semana)
const NIGHT_TZ = pickZone((h) => h < 6 || h >= 22);

// ---------------- fonte (oráculo de texto) ----------------
const FONTE = parseFonte();
function fonteView(code: string, medium: 'WHATSAPP' | 'EMAIL', variant: string, lang: Lang) {
  const sc = textStepOf(code as never);
  const b = FONTE.blocks.find((x) => x.stepCode === sc && x.medium === medium && x.variant === variant)
    ?? FONTE.blocks.find((x) => x.stepCode === sc && x.medium === medium && x.variant === 'NONE');
  if (!b) return null;
  return { heading: b.heading, view: aplicaSup40(b.langs[lang], medium, lang)! };
}
const FOOTER: Record<Lang, string> = { 'es-AR': '_Si no querés recibir más mensajes, respondé BAJA._', 'pt-BR': '_Se você não quiser receber mais mensagens, responda SAIR._' };
// Autoteste do oráculo: SIM_SABOTAGE=1 corrompe o rodapé es-AR esperado e soma 1 min ao "4 h úteis" → as linhas WhatsApp es-AR e o C-E têm de virar ❌.
if (process.env.SIM_SABOTAGE) FOOTER['es-AR'] += ' X';
const SAB_MIN = process.env.SIM_SABOTAGE ? 1 : 0;
const SUP39_T1B_ES = ['¿Qué tal si seguís desde donde lo dejaste?', '👉 {item_pendente}', 'Cuanto antes termines, antes elegís tu horario de encuadre.'];
const fill = (s: string, v: Record<string, string>) => s.replace(/\{([a-z_0-9]+)\}/g, (m, k: string) => (k in v ? v[k] : m));
const unesc = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
const TAGGED = /^(.*?)((?:\[(?:Botão|Botón|Link): [^\]]+\]\s*)+)→\s*(\S+)$/;
const visible = (line: string) => {
  const m = line.match(TAGGED);
  return m ? `${m[1]}${[...m[2].matchAll(/\[(?:Botão|Botón|Link): ([^\]]+)\]/g)].map((x) => x[1]).join(' ')}` : line;
};
/** Linha esperada com `{var}` → regex que captura o valor (para o e-mail, cujos valores não ficam gravados). */
function matchTemplated(expected: string, actual: string, vals: Record<string, string>): boolean {
  const vars: string[] = [];
  const re = new RegExp(`^${expected.split(/(\{[a-z_0-9]+\})/).map((p) => {
    const m = p.match(/^\{([a-z_0-9]+)\}$/);
    if (m) { vars.push(m[1]); return '(.+?)'; }
    return p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }).join('')}$`, 's');
  const got = actual.match(re);
  if (!got) return false;
  vars.forEach((v, i) => { vals[v] = got[i + 1]; });
  return true;
}

// ---------------- relatório ----------------
type Row = { due: Date | null; step: string; medium: string; template: string; text: string; expected: string; ok: boolean | null; why?: string };
type Scn = { id: string; title: string; tz: string; lang: Lang; t0: Date | null; rows: Row[]; notes: string[] };
const SCN: Scn[] = [];
const DIVERG: string[] = [];
let cur: Scn;
function scenario(id: string, title: string, tz: string, lang: Lang) { cur = { id, title, tz, lang, t0: null, rows: [], notes: [] }; SCN.push(cur); }
const note = (s: string) => cur.notes.push(s);
function row(r: Row) { cur.rows.push(r); if (r.ok === false) DIVERG.push(`${cur.id} · ${r.step}/${r.medium}: ${r.why ?? r.expected}`); }
const check = (step: string, ok: boolean, expected: string, got: string, why?: string) =>
  row({ due: null, step, medium: '—', template: '—', text: got, expected, ok, why: ok ? undefined : why ?? `esperado ${expected}, veio ${got}` });

describe('SIMULAÇÃO régua 123 — todos os fluxos @integration', () => {
  const api = createApiClient();
  const meet = new FakeMeetConference();
  let pool: Pool;
  let auth: { headers: { Authorization: string } };
  let grants: typeof import('./helpers/countryGrant');
  let hostUid: string;
  let patientId: string;
  let composer: PgReguaMessageComposer;
  let seq = 0;
  const workers: string[] = [];
  const jobs: string[] = [];
  const addresses: string[] = [];

  // ---------- consultas ----------
  type StepRow = { id: string; instance_id: string; step_code: string; medium: string; variant: string; due_at: Date; status: string; skip_reason: string | null; outbox_id: string | null; email_message_id: string | null; offered_slots: Date[] | null };
  const inst = async (workerId: string, regua: string, jobId?: string | null) =>
    (await pool.query(`SELECT * FROM regua_instances WHERE worker_id = $1 AND regua = $2 AND ($3::uuid IS NULL OR job_posting_id = $3) ORDER BY started_at DESC`, [workerId, regua, jobId ?? null])).rows;
  const steps = async (instanceId: string): Promise<StepRow[]> =>
    (await pool.query(`SELECT * FROM regua_steps WHERE instance_id = $1 ORDER BY due_at, step_code, medium`, [instanceId])).rows;
  const stepOf = async (instanceId: string, code: string, medium: string): Promise<StepRow | undefined> =>
    (await steps(instanceId)).find((s) => s.step_code === code && s.medium === medium);
  const signals = async (instanceId: string) =>
    (await pool.query(`SELECT id, kind, resolution FROM regua_recruiter_signals WHERE instance_id = $1 ORDER BY opened_at`, [instanceId])).rows;
  const outboxCount = async (workerId: string) => Number((await pool.query(`SELECT count(*) n FROM messaging_outbox WHERE worker_id = $1`, [workerId])).rows[0].n);

  // ---------- gatilhos pela borda ----------
  const processEvent = async (event: string, payload: Record<string, unknown>) => {
    const { rows } = await pool.query(`INSERT INTO domain_events (event, payload) VALUES ($1, $2::jsonb) RETURNING id`, [event, JSON.stringify(payload)]);
    const res = await api.post('/api/internal/events/process', { message: { data: b64({ eventId: rows[0].id }) } }, SECRET);
    if (![200, 204].includes(res.status)) throw new Error(`${event} → ${res.status}`);
  };
  const inbound = (fields: Record<string, string>) => api.post('/api/webhooks/twilio/inbound', new URLSearchParams(fields).toString(), { ...FORM, validateStatus: () => true });
  async function replyTo(phone: string, s: StepRow | undefined, fields: Record<string, string>): Promise<number> {
    let sid = '';
    if (s?.outbox_id) {
      sid = `SM${randomUUID().replace(/-/g, '')}`.slice(0, 34);
      await pool.query(`UPDATE messaging_outbox SET twilio_sid = $2 WHERE id = $1`, [s.outbox_id, sid]);
    }
    return (await inbound({ From: `whatsapp:${phone}`, ...fields, ...(sid ? { OriginalRepliedMessageSid: sid } : {}) })).status;
  }
  const deliverPrescreening = async (c: Case, type: 'COMPLETED' | 'ANALYZED', verdict: string | null = null) => {
    const e = { eventId: randomUUID(), type, sessionId: c.sessionId, workerId: c.workerId, jobPostingId: c.jobId, verdict, score: type === 'ANALYZED' ? 7.5 : null, source: 'engine', occurredAt: new Date().toISOString() };
    const res = await api.post('/api/internal/prescreening/events', { message: { data: b64(e), messageId: '1' }, subscription: 'sub' }, { ...SECRET, validateStatus: () => true });
    if (res.status !== 200) throw new Error(`prescreening ${type} → ${res.status}`);
  };
  /** O tempo chegou: due_at → passado; dispara a rota da Cloud Task. Devolve o status HTTP. */
  async function fireRaw(stepId: string): Promise<number> {
    await pool.query(`UPDATE regua_steps SET due_at = LEAST(due_at, now() - interval '1 second') WHERE id = $1 AND status = 'SCHEDULED'`, [stepId]);
    return (await api.post(`/api/internal/regua/steps/${stepId}/fire`, {}, { ...SECRET, validateStatus: () => true })).status;
  }

  // ---------- conferência de horário ----------
  /** Snapshot dos due_at ANTES de qualquer disparo: { 'C0/WHATSAPP': {due,variant,status} }. */
  const plan = new Map<string, Map<string, StepRow>>();
  async function snapshot(instanceId: string) {
    const m = plan.get(instanceId) ?? new Map<string, StepRow>();
    for (const s of await steps(instanceId)) if (!m.has(`${s.step_code}/${s.medium}`)) m.set(`${s.step_code}/${s.medium}`, s);
    plan.set(instanceId, m);
  }
  /** Linha de HORÁRIO: compara o due_at gravado (snapshot) com o oráculo. */
  function timing(instanceId: string, code: string, medium: string, expectedAt: Date | null, rule: string, tolMs = 2000) {
    const s = plan.get(instanceId)?.get(`${code}/${medium}`);
    if (!s) {
      row({ due: null, step: code, medium, template: '—', text: 'NÃO AGENDADO', expected: `${rule}`, ok: expectedAt === null, why: expectedAt ? `passo não foi agendado (${rule})` : undefined });
      return;
    }
    if (expectedAt === null) { row({ due: s.due_at, step: code, medium, template: '—', text: `agendado ${s.status}${s.skip_reason ? `/${s.skip_reason}` : ''}`, expected: rule, ok: false, why: `passo agendado mas a regra diz que não (${rule})` }); return; }
    const ok = Math.abs(+s.due_at - +expectedAt) <= tolMs;
    row({ due: s.due_at, step: code, medium, template: '(agenda)', text: `due_at ${fmtLocal(s.due_at, cur.tz)} · variante ${s.variant}`, expected: `${rule} → ${fmtOffset(+expectedAt - +cur.t0!)} (${fmtLocal(expectedAt, cur.tz)})`, ok,
      why: ok ? undefined : `due_at ${fmtLocal(s.due_at, cur.tz)} ≠ esperado ${fmtLocal(expectedAt, cur.tz)} (${rule})` });
  }

  // ---------- conferência de conteúdo ----------
  async function fire(instanceId: string, code: string, opts: { media?: string[]; lang?: Lang; expectStatus?: string; varChecks?: (v: Record<string, string>) => string[] } = {}): Promise<void> {
    const media = opts.media ?? ['WHATSAPP', 'EMAIL'];
    const lang = opts.lang ?? cur.lang;
    for (const medium of media) {
      const before = await stepOf(instanceId, code, medium);
      if (!before) { row({ due: null, step: code, medium, template: '—', text: 'passo não existe', expected: 'passo agendado', ok: false, why: `${code}/${medium} não existe na instância` }); continue; }
      const due = plan.get(instanceId)?.get(`${code}/${medium}`)?.due_at ?? before.due_at;
      const http = await fireRaw(before.id);
      const s = (await stepOf(instanceId, code, medium))!;
      const want = opts.expectStatus ?? 'QUEUED';
      if (s.status !== want || http !== 204) {
        row({ due, step: code, medium, template: '—', text: `HTTP ${http} · ${s.status}${s.skip_reason ? `/${s.skip_reason}` : ''}`, expected: want, ok: false, why: `status ${s.status}/${s.skip_reason ?? ''} (esperado ${want})` });
        continue;
      }
      if (want !== 'QUEUED') { row({ due, step: code, medium, template: '—', text: `${s.status}${s.skip_reason ? `/${s.skip_reason}` : ''} · 0 envio`, expected: want, ok: true }); continue; }
      if (medium === 'WHATSAPP') {
        const { rows: [o] } = await pool.query(`SELECT template_slug, variables, status FROM messaging_outbox WHERE id = $1`, [s.outbox_id]);
        await checkWhatsApp(s, due, lang, o.template_slug, o.variables ?? {}, o.status, opts.varChecks, '');
      } else await checkEmail(instanceId, s, due, lang, opts.varChecks, 'AR', '');
      if (lang === 'es-AR') await alsoPt(instanceId, s, due, opts.varChecks);
    }
  }
  /** pt-BR não sai pela API (canReceive barra country ≠ AR: COUNTRY_BLOCKED). O texto pt-BR é composto EM PROCESSO pelo mesmo composer, mesmo passo. */
  async function alsoPt(instanceId: string, s: StepRow, due: Date, varChecks?: (v: Record<string, string>) => string[]) {
    if (s.medium === 'EMAIL') return checkEmail(instanceId, s, due, 'pt-BR', varChecks, 'BR', ' (pt-BR em processo)');
    const { rows: [i] } = await pool.query(`SELECT * FROM regua_instances WHERE id = $1`, [instanceId]);
    const msg = await composer.compose({ step: toStep(s), instance: toInst(i), country: 'BR', linkToken: null });
    if (!msg || msg.medium !== 'WHATSAPP') { row({ due, step: s.step_code, medium: 'WHATSAPP (pt-BR em processo)', template: '—', text: 'composer null', expected: 'texto pt-BR', ok: false, why: 'composer devolveu null para pt-BR' }); return; }
    await checkWhatsApp(s, due, 'pt-BR', msg.templateSlug, msg.variables, 'pending', varChecks, ' (pt-BR em processo)');
  }
  const toStep = (s: StepRow) => ({ id: s.id, instanceId: s.instance_id, stepCode: s.step_code, medium: s.medium, variant: s.variant, dueAt: s.due_at, status: s.status, offeredSlots: s.offered_slots ?? undefined }) as never;
  const toInst = (i: Record<string, unknown>) => ({ id: i.id, regua: i.regua, workerId: i.worker_id, jobPostingId: i.job_posting_id, startedAt: i.started_at, endedAt: i.ended_at }) as never;
  async function checkWhatsApp(s: StepRow, due: Date, lang: Lang, slug: string, variables: Record<string, string>, outStatus: string, varChecks: ((v: Record<string, string>) => string[]) | undefined, tag: string) {
    const o = { template_slug: slug, variables, status: outStatus };
    const tpl = TEMPLATES.find((t) => t.medium === 'WHATSAPP' && t.slug === o.template_slug) as (typeof TEMPLATES)[number] & { body: string; buttons: { title: string }[]; vars: string[] } | undefined;
    const vars: Record<string, string> = o.variables ?? {};
    const fv = fonteView(s.step_code, 'WHATSAPP', s.variant, lang);
    const problems: string[] = [];
    if (!tpl) problems.push(`slug ${o.template_slug} não está no catálogo`);
    if (tpl && tpl.language !== lang) problems.push(`idioma ${tpl.language} ≠ ${lang}`);
    if (o.status !== 'pending') problems.push(`outbox status ${o.status} (esperado pending: nada sai)`);
    for (const v of tpl?.vars ?? []) if (!vars[v]) problems.push(`variável {${v}} vazia`);
    let actualLines: string[] = [];
    if (tpl) actualLines = fill(tpl.body, vars).split('\n');
    let expectedDesc = '(sem bloco na fonte)';
    if (fv) {
      expectedDesc = `fonte «${fv.heading}» ${lang}`;
      let exp = fv.view.lines.slice();
      if (o.template_slug === 'regua_t1_pt_br') exp = exp.filter((l, i) => l !== exp[i - 1]); // SUP-39
      const expLines = [...exp.map((l) => fill(l, vars)), '', FOOTER[lang]];
      if (o.template_slug === 'regua_t1b_es_ar') { // SUP-39: 3 linhas acrescentadas (posição livre)
        const need = [...exp, ...SUP39_T1B_ES].map((l) => fill(l, vars));
        const miss = need.filter((l) => !actualLines.includes(l));
        if (miss.length) problems.push(`faltam linhas: ${miss.join(' | ')}`);
      } else if (JSON.stringify(expLines) !== JSON.stringify(actualLines)) {
        const i = expLines.findIndex((l, k) => l !== actualLines[k]);
        problems.push(`linha ${i + 1}: esperado «${expLines[i]}» veio «${actualLines[i] ?? '(nada)'}»`);
      }
      const bExp = fv.view.buttons;
      const bGot = (tpl?.buttons ?? []).map((b) => b.title);
      if (JSON.stringify(bExp) !== JSON.stringify(bGot)) problems.push(`botões esperado [${bExp.join('] [')}] veio [${bGot.join('] [')}]`);
    } else if (s.step_code !== 'C_L2_YES') problems.push('sem bloco correspondente na fonte');
    if (varChecks) problems.push(...varChecks(vars));
    const vtxt = Object.entries(vars).filter(([k]) => k !== 'nome').map(([k, v]) => `${k}=${String(v).slice(0, 60)}`).join('; ');
    row({ due, step: s.step_code, medium: `WHATSAPP${tag}`, template: o.template_slug, text: `«${actualLines[0] ?? ''}» · ${vtxt}${tpl?.buttons?.length ? ` · botões [${tpl.buttons.map((b) => b.title).join('] [')}]` : ''}`,
      expected: expectedDesc, ok: problems.length === 0, why: problems.join('; ') || undefined });
  }
  async function checkEmail(instanceId: string, s: StepRow, due: Date, lang: Lang, varChecks: ((v: Record<string, string>) => string[]) | undefined, country: string, tag: string) {
    const problems: string[] = [];
    if (!/^test-sink-/.test(s.email_message_id ?? '')) problems.push(`email_message_id ${s.email_message_id} não é do sink`);
    const { rows: [i] } = await pool.query(`SELECT * FROM regua_instances WHERE id = $1`, [instanceId]);
    const msg = await composer.compose({ step: toStep(s), instance: toInst(i), country, linkToken: 'x' });
    const fv = fonteView(s.step_code, 'EMAIL', s.variant, lang);
    const vals: Record<string, string> = {};
    let first = '';
    let subject = '';
    if (!msg || msg.medium !== 'EMAIL') problems.push('composer devolveu null (sem template/variável)');
    else {
      subject = msg.subject;
      const paras = [...msg.html.matchAll(/<p[^>]*>(.*?)<\/p>/g)].map((m) => unesc(m[1].replace(/<[^>]+>/g, '')));
      const hrefs = [...msg.html.matchAll(/href="([^"]*)"/g)].map((m) => unesc(m[1]));
      first = paras[0] ?? '';
      if (hrefs.some((h) => !h || h.includes('{'))) problems.push(`link sem valor: ${hrefs.filter((h) => !h || h.includes('{')).join(' ')}`);
      if (/\{[a-z_0-9]+\}/.test(msg.subject + msg.html)) problems.push('variável crua no e-mail');
      if (!fv) problems.push('sem bloco na fonte');
      else {
        if (!matchTemplated(fv.view.subject ?? '', subject, vals)) problems.push(`assunto esperado «${fv.view.subject}» veio «${subject}»`);
        const exp = fv.view.lines.map(visible);
        const baixa = (lang === 'es-AR' ? 'Dejar de recibir mensajes' : 'Deixar de receber mensagens') + (SAB_MIN ? ' X' : '');
        if (paras.length !== exp.length + 1 || paras[paras.length - 1] !== baixa) problems.push(`nº de parágrafos ${paras.length} (esperado ${exp.length} + link de baixa)`);
        exp.forEach((l, k) => { if (!matchTemplated(l, paras[k] ?? '', vals)) problems.push(`linha ${k + 1}: esperado «${l}» veio «${paras[k] ?? '(nada)'}»`); });
      }
    }
    if (varChecks) problems.push(...varChecks(vals));
    const vtxt = Object.entries(vals).filter(([k]) => !k.startsWith('link_') || k === 'link_vaga').map(([k, v]) => `${k}=${String(v).slice(0, 50)}`).join('; ');
    row({ due, step: s.step_code, medium: `EMAIL${tag}`, template: `e-mail «${subject.slice(0, 60)}»`, text: `«${first.slice(0, 90)}» · ${vtxt}`,
      expected: fv ? `fonte «${fv.heading}» ${lang}` : '(sem bloco)', ok: problems.length === 0, why: problems.join('; ') || undefined });
  }

  // ---------- massa ----------
  type Case = { workerId: string; jobId: string; jobIds: string[]; phone: string; sessionId: string; base: { lat: number; lng: number } };
  async function vaga(base: { lat: number; lng: number }, tz: string, opts: { priority?: string; host?: boolean; title?: string } = {}): Promise<string> {
    seq += 1;
    const addressId = (await pool.query(
      `INSERT INTO patient_addresses (patient_id, country, city, neighborhood, address_formatted, lat, lng) VALUES ($1, 'AR', 'Ciudad QA', 'Barrio QA ${seq}', 'Calle Falsa 123 QA', $2, $3) RETURNING id`,
      [patientId, base.lat, base.lng])).rows[0].id;
    addresses.push(addressId);
    const { rows: [vn] } = await pool.query("SELECT nextval('job_postings_vacancy_number_seq') AS vn");
    const jobId = (await pool.query(
      `INSERT INTO job_postings (vacancy_number, case_number, title, description, status, patient_id, patient_address_id, country, is_draft, is_test, social_short_links, timezone, assignee_uid, schedule, priority)
       VALUES ($1, $2, $3, '', 'SEARCHING', $4, $5, 'AR', false, false, '{"site": "https://enl.example.test/x"}'::jsonb, $6, $7, $8::jsonb, $9) RETURNING id`,
      [parseInt(vn.vn, 10), 99125000 + seq, opts.title ?? `${TAG} vaga ${seq}`, patientId, addressId, tz, opts.host ? hostUid : null,
        JSON.stringify([{ dayOfWeek: 1, startTime: '08:00', endTime: '14:00' }, { dayOfWeek: 3, startTime: '08:00', endTime: '14:00' }]), opts.priority ?? null])).rows[0].id;
    await pool.query(`INSERT INTO prescreening_questionnaire_load (job_posting_id) VALUES ($1)`, [jobId]).catch(() => undefined);
    jobs.push(jobId);
    return jobId;
  }
  async function worker(base: { lat: number; lng: number }, tz: string, country: 'AR' | 'BR', distKm: number, forced?: string): Promise<{ workerId: string; phone: string }> {
    seq += 1;
    const workerId = forced ?? randomUUID();
    const digits = String(Date.now()).slice(-6) + String(seq).padStart(2, '0');
    const phone = country === 'AR' ? `+54911${digits}` : `+55119${digits}`;
    await pool.query(
      `INSERT INTO workers (id, auth_uid, email, phone, country, timezone, status, occupation, is_test, lgpd_consent_at, first_name_encrypted, last_name_encrypted)
       VALUES ($1, $2, $3, $4, $5, $6, 'REGISTERED', 'AT', false, now(), $7, $8)`,
      [workerId, `uid-${TAG}-${seq}`, `at.${TAG}.${seq}@example.test`, phone, country, tz, enc('María'), enc('QA')]);
    await pool.query(`INSERT INTO worker_service_areas (worker_id, latitude, longitude, radius_km, work_zone, address_line) VALUES ($1, $2, $3, 30, 'Zona QA', 'Calle Falsa 123 QA')`,
      [workerId, base.lat + distKm / KM, base.lng]);
    workers.push(workerId);
    return { workerId, phone };
  }
  let baseSeq = 0;
  const newBase = () => { baseSeq += 1; return { lat: -40 - baseSeq * 0.7, lng: -20 - (seq % 7) * 0.7 }; }; // Atlântico Sul: nenhum AT de outra suíte no raio
  /** Escolhe um workerId cuja variante A/B (DF-16) para esta vaga é a pedida. */
  function idFor(jobId: string, v: 'A' | 'B'): string { for (;;) { const id = randomUUID(); if (abVariant(id, jobId, null) === v) return id; } }

  /** Convite: vaga + AT a 3 km + vacancy.created → R01. */
  async function convite(tz: string, country: 'AR' | 'BR', o: { variant?: 'A' | 'B'; priority?: string } = {}) {
    const base = newBase();
    const jobId = await vaga(base, tz, { priority: o.priority });
    const w = await worker(base, tz, country, 3, o.variant ? idFor(jobId, o.variant) : undefined);
    await processEvent('vacancy.created', { jobPostingId: jobId });
    const [r] = await inst(w.workerId, 'R01_INVITE', jobId);
    if (!r) throw new Error('R01 não abriu');
    cur.t0 = r.started_at;
    await snapshot(r.id);
    return { ...w, jobId, jobIds: [jobId], sessionId: randomUUID(), base, r01: r.id as string };
  }
  function r01Timing(id: string, variantC0: string) {
    const t0 = cur.t0!; const tz = cur.tz;
    const c0 = windowNext(t0, tz);
    for (const m of ['WHATSAPP', 'EMAIL']) {
      timing(id, 'C0', m, c0, 'C0 imediato (T0), janela 8–21 h');
      timing(id, 'C_L1', m, windowNext(new Date(+c0 + 30 * MIN), tz), 'C-L1 +30 min');
      timing(id, 'C_L2', m, windowNext(new Date(+c0 + 120 * MIN), tz), 'C-L2 +2 h');
      timing(id, 'C_E', m, businessAfter(c0, 240 + SAB_MIN, tz), 'C-E 4 h contadas só entre 8 h e 21 h');
    }
    const v = plan.get(id)!.get('C0/WHATSAPP')!.variant;
    check('C0 variante', v === variantC0, variantC0, v);
  }
  const linkVaga = (jobId: string) => (v: Record<string, string>) => (v.link_vaga && v.link_vaga !== vacancyPublicUrl(jobId) ? [`link_vaga ${v.link_vaga} ≠ ${vacancyPublicUrl(jobId)}`] : []);
  async function endOf(id: string) { const { rows: [i] } = await pool.query(`SELECT ended_at, end_reason FROM regua_instances WHERE id = $1`, [id]); return i.ended_at ? i.end_reason : 'ABERTA'; }
  async function statuses(id: string, codes: string[]) { return (await steps(id)).filter((s) => codes.includes(s.step_code)).map((s) => `${s.step_code}/${s.medium}:${s.status}`).sort().join(' '); }
  async function newProfileCase(tz: string, country: 'AR' | 'BR', complete: false | 'complete' | 'completeWithEmptyUrl', nJobs = 1, host = false): Promise<Case> {
    const base = newBase();
    const jobIds: string[] = [];
    for (let k = 0; k < nJobs; k++) jobIds.push(await vaga(base, tz, { host }));
    const w = await worker(base, tz, country, 3);
    for (const j of jobIds) await pool.query(`INSERT INTO worker_job_applications (worker_id, job_posting_id, application_funnel_stage, source) VALUES ($1, $2, 'INVITED', 'portal')`, [w.workerId, j]);
    if (complete) {
      await completeWorkerProfile(pool, w.workerId, 'validated');
      if (complete === 'completeWithEmptyUrl') await pool.query(`UPDATE worker_documents SET criminal_record_url = '' WHERE worker_id = $1`, [w.workerId]);
      await pool.query(`UPDATE workers SET phone = $2 WHERE id = $1`, [w.workerId, w.phone]);
    }
    return { ...w, jobId: jobIds[0], jobIds, sessionId: randomUUID(), base };
  }
  const applicationCreated = async (c: Case, jobId = c.jobId) => {
    const { rows: [a] } = await pool.query(`SELECT id FROM worker_job_applications WHERE worker_id = $1 AND job_posting_id = $2`, [c.workerId, jobId]);
    await processEvent('application.created', { applicationId: a.id, workerId: c.workerId, vacancyId: jobId, source: 'portal' });
  };

  beforeAll(async () => {
    await waitForBackend(api);
    pool = new Pool({ connectionString: DATABASE_URL });
    const { rows: [db] } = await pool.query('SELECT current_database() AS d');
    if (db.d !== 'enlite_e2e') throw new Error(`banco inesperado: ${db.d}`);
    jest.isolateModules(() => { grants = require('./helpers/countryGrant'); });
    const adminUid = `regua123-sim-admin-${RUN}`;
    await grants.grantDefaultCountries(adminUid, { force: true });
    auth = { headers: { Authorization: `Bearer ${await getMockToken(api, { uid: adminUid, email: `regua123-sim-${RUN}@e2e.local`, role: 'admin', countryGrant: false })}` } };
    const host = await insertInterviewHost(pool, { email: HOST_EMAIL, displayName: 'Recrutadora QA' });
    hostUid = host.uid as string;
    await pool.query(`INSERT INTO tactiq_links (host_email, firebase_uid, status) VALUES ($1, $2, 'linked')`, [HOST_EMAIL, hostUid]);
    patientId = (await pool.query(
      `INSERT INTO patients (clickup_task_id, first_name, last_name, country, status, case_number, service_type, service_start_date)
       VALUES ($1, 'Ficticia', 'Paciente QA', 'AR', 'ACTIVE', $2, ARRAY['AT'], DATE '2027-02-01') RETURNING id`, [TAG, 99125990 + Math.floor(Math.random() * 9)])).rows[0].id;
    const names = { generate: async (w: string, f: string) => `tok:${w}:${f}`, resolveVariables: async (v: Record<string, string>) => {
      const out: Record<string, string> = {};
      for (const [k, t] of Object.entries(v)) {
        const [, w, f] = t.split(':');
        const { rows: [r] } = await pool.query(`SELECT ${f === 'first_name' ? 'first_name_encrypted' : 'first_name_encrypted'} AS x FROM workers WHERE id = $1`, [w]);
        out[k] = Buffer.from(r?.x ?? '', 'base64').toString('utf8');
      }
      return out;
    } };
    const repo = new PgReguaRepository(pool);
    composer = new PgReguaMessageComposer(pool, names as never, new HmacActionTokens(LINK_SECRET), { now: () => new Date() }, 'https://api.enlite.health', repo);
  }, 120000);

  afterAll(async () => {
    writeReport();
    for (const w of workers) {
      await pool.query(`DELETE FROM messaging_outbox WHERE worker_id = $1`, [w]).catch(() => undefined);
      await pool.query(`DELETE FROM messaging_opt_out WHERE worker_id = $1`, [w]).catch(() => undefined);
      await pool.query(`DELETE FROM regua_instances WHERE worker_id = $1`, [w]).catch(() => undefined);
      await pool.query(`DELETE FROM domain_events WHERE payload->>'workerId' = $1`, [w]).catch(() => undefined);
      await pool.query(`DELETE FROM invite_decline_reasons WHERE stage_history_id IN (SELECT h.id FROM worker_job_application_stage_history h JOIN worker_job_applications a ON a.id = h.application_id WHERE a.worker_id = $1)`, [w]).catch(() => undefined);
      await pool.query(`DELETE FROM encuadres WHERE worker_id = $1`, [w]).catch(() => undefined);
      await pool.query(`DELETE FROM worker_job_application_stage_history WHERE application_id IN (SELECT id FROM worker_job_applications WHERE worker_id = $1)`, [w]).catch(() => undefined);
      await pool.query(`DELETE FROM worker_job_applications WHERE worker_id = $1`, [w]).catch(() => undefined);
    }
    for (const j of jobs) {
      await pool.query(`DELETE FROM domain_events WHERE payload->>'jobPostingId' = $1 OR payload->>'vacancyId' = $1`, [j]).catch(() => undefined);
      await pool.query(`DELETE FROM wja_contact_notes WHERE job_posting_id = $1`, [j]).catch(() => undefined);
      await pool.query(`DELETE FROM job_postings WHERE id = $1`, [j]).catch(() => undefined);
    }
    await cleanWorkerProfile(pool, workers).catch(() => undefined);
    for (const w of workers) {
      await pool.query(`DELETE FROM worker_service_areas WHERE worker_id = $1`, [w]).catch(() => undefined);
      await pool.query(`DELETE FROM workers WHERE id = $1`, [w]).catch(() => undefined);
    }
    await pool.query(`DELETE FROM patient_addresses WHERE patient_id = $1`, [patientId]).catch(() => undefined);
    await pool.query(`DELETE FROM patients WHERE clickup_task_id = $1`, [TAG]).catch(() => undefined);
    await pool.query(`DELETE FROM tactiq_links WHERE lower(host_email) = lower($1)`, [HOST_EMAIL]).catch(() => undefined);
    await deleteInterviewHosts(pool, [HOST_EMAIL]).catch(() => undefined);
    await grants?.cleanupDefaultCountryGrant();
    await pool.end();
    const { DatabaseConnection } = await import('@shared/database/DatabaseConnection');
    await DatabaseConnection.getInstance().getPool().end().catch(() => undefined);
  });

  /** Cada cenário roda isolado: erro inesperado vira ❌ no relatório e o próximo segue. */
  const run = (name: string, fn: () => Promise<void>) => it(name, async () => {
    try { await fn(); } catch (e) { row({ due: null, step: 'ERRO', medium: '—', template: '—', text: (e as Error).message.slice(0, 300), expected: 'cenário completo', ok: false, why: `cenário abortou: ${(e as Error).message.slice(0, 200)}` }); }
  }, 180000);

  // ====================== RÉGUA 01 ======================
  run('R01-A convite sem resposta, variante A, es-AR, dia', async () => {
    scenario('R01-A', 'Convite sem resposta até o C-E — variante A, es-AR (WhatsApp + e-mail)', DAY_TZ, 'es-AR');
    const c = await convite(DAY_TZ, 'AR', { variant: 'A' });
    r01Timing(c.r01, 'A');
    for (const code of ['C0', 'C_L1', 'C_L2', 'C_E']) await fire(c.r01, code, { varChecks: linkVaga(c.jobId) });
    const end = await endOf(c.r01);
    check('fim R01', end === 'SEQUENCE_FINISHED', 'SEQUENCE_FINISHED após o C-E', end);
  });

  run('R01-B convite variante B, pt-BR', async () => {
    scenario('R01-B', 'Convite sem resposta até o C-E — variante B, es-AR', DAY_TZ, 'es-AR');
    const c = await convite(DAY_TZ, 'AR', { variant: 'B' });
    r01Timing(c.r01, 'B');
    for (const code of ['C0', 'C_L1', 'C_L2', 'C_E']) await fire(c.r01, code, { varChecks: linkVaga(c.jobId) });
  });

  run('R01-U urgente', async () => {
    scenario('R01-U', 'Convite de vaga URGENTE (fora do A/B; C-L1 segue A/B)', DAY_TZ, 'es-AR');
    const c = await convite(DAY_TZ, 'AR', { priority: 'URGENT' });
    r01Timing(c.r01, 'URGENT');
    const v1 = plan.get(c.r01)!.get('C_L1/WHATSAPP')!.variant;
    check('C-L1 variante (urgente)', ['A', 'B'].includes(v1), 'A ou B (hash)', v1);
    await fire(c.r01, 'C0');
    await fire(c.r01, 'C_L1', { media: ['WHATSAPP'] });
  });

  run('R01-N duas vagas para o mesmo AT', async () => {
    scenario('R01-N', '2 vagas abertas perto do mesmo AT → 1 C0 por vaga (fonte: "cada vaga gera um C0 individual")', DAY_TZ, 'es-AR');
    const base = newBase();
    const j1 = await vaga(base, DAY_TZ); const j2 = await vaga(base, DAY_TZ);
    const w = await worker(base, DAY_TZ, 'AR', 3);
    await processEvent('vacancy.created', { jobPostingId: j1 });
    await processEvent('vacancy.created', { jobPostingId: j2 });
    const all = await inst(w.workerId, 'R01_INVITE');
    check('nº de R01', all.length === 2, '2 instâncias (uma por vaga)', String(all.length));
    cur.t0 = all[all.length - 1]?.started_at ?? null;
    for (const i of all) { await snapshot(i.id); timing(i.id, 'C0', 'WHATSAPP', windowNext(i.started_at, DAY_TZ), `C0 da vaga ${i.job_posting_id === j1 ? 1 : 2}`); await fire(i.id, 'C0', { media: ['WHATSAPP'], varChecks: linkVaga(i.job_posting_id) }); }
  });

  run('R01-NOITE AR', async () => {
    scenario('R01-NOITE', 'Vaga criada de madrugada no fuso da vaga (AR real) → tudo vai para as 8 h; disparo à noite é reagendado', NIGHT_TZ, 'es-AR');
    const c = await convite(NIGHT_TZ, 'AR');
    r01Timing(c.r01, plan.get(c.r01)!.get('C0/WHATSAPP')!.variant);
    const s = (await stepOf(c.r01, 'C0', 'WHATSAPP'))!;
    const http = await fireRaw(s.id);
    const after = (await stepOf(c.r01, 'C0', 'WHATSAPP'))!;
    const n = await outboxCount(c.workerId);
    check('disparo do C0 fora da janela', http === 204 && after.status === 'SCHEDULED' && n === 0 && +after.due_at === +windowNext(new Date(), NIGHT_TZ),
      'continua SCHEDULED, due_at → 8 h seguintes, 0 outbox', `${after.status} · due ${fmtLocal(after.due_at, NIGHT_TZ)} · outbox ${n}`);
  });

  run('R01-TARDE atravessa noite/fim de semana', async () => {
    scenario('R01-TARDE', 'Vaga criada às ~19–20 h → C-L2 e C-E atravessam a noite (e o fim de semana, se for sexta no fuso)', EVENING_TZ, 'es-AR');
    if (!EVENING_TZ) { note('NÃO SIMULADO: nenhum fuso da lista estava entre 18:30 e 20:45 na hora da rodada.'); return; }
    const c = await convite(EVENING_TZ, 'AR');
    r01Timing(c.r01, plan.get(c.r01)!.get('C0/WHATSAPP')!.variant);
    const ce = plan.get(c.r01)!.get('C_E/WHATSAPP')!.due_at;
    note(`T0 ${fmtLocal(cur.t0!, EVENING_TZ)} → C-E ${fmtLocal(ce, EVENING_TZ)} (dia da semana do C-E: ${DateTime.fromJSDate(ce, { zone: EVENING_TZ }).setLocale('pt-BR').toFormat('cccc')}). O código conta 8–21 h todos os dias (sem pular sábado/domingo).`);
    await fire(c.r01, 'C0', { media: ['WHATSAPP'] });
  });

  run('R01-APPLY botão do C0', async () => {
    scenario('R01-APPLY', 'Botão "Quiero postularme" do C0 → link da vaga (C_L2_YES); R01 segue aberta até postular', DAY_TZ, 'es-AR');
    const c = await convite(DAY_TZ, 'AR');
    await fire(c.r01, 'C0', { media: ['WHATSAPP'] });
    const t = new Date();
    const st = await replyTo(c.phone, await stepOf(c.r01, 'C0', 'WHATSAPP'), { ButtonPayload: 'REGUA_APPLY' });
    check('inbound APPLY', st === 200, 'HTTP 200', String(st));
    await snapshot(c.r01);
    timing(c.r01, 'C_L2_YES', 'WHATSAPP', windowNext(t, DAY_TZ), 'resposta imediata ao botão', 30_000);
    await fire(c.r01, 'C_L2_YES', { media: ['WHATSAPP'], varChecks: linkVaga(c.jobId) });
    check('R01 depois do APPLY', (await endOf(c.r01)) === 'ABERTA', 'ABERTA (só fecha com a postulação)', await endOf(c.r01));
  });

  run('R01-YES botão do C-L2', async () => {
    scenario('R01-YES', '"Sí, quiero la vacante" (REGUA_YES) no C-L2 → link da vaga', DAY_TZ, 'es-AR');
    const c = await convite(DAY_TZ, 'AR');
    for (const code of ['C0', 'C_L1', 'C_L2']) await fire(c.r01, code, { media: ['WHATSAPP'] });
    const t = new Date();
    const st = await replyTo(c.phone, await stepOf(c.r01, 'C_L2', 'WHATSAPP'), { ButtonPayload: 'REGUA_YES' });
    check('inbound YES', st === 200, 'HTTP 200', String(st));
    await snapshot(c.r01);
    timing(c.r01, 'C_L2_YES', 'WHATSAPP', windowNext(t, DAY_TZ), 'resposta imediata ao botão', 30_000);
    await fire(c.r01, 'C_L2_YES', { media: ['WHATSAPP'], varChecks: linkVaga(c.jobId) });
    const ce = await statuses(c.r01, ['C_E']);
    check('C-E depois do YES', ce === 'C_E/EMAIL:SCHEDULED C_E/WHATSAPP:SCHEDULED', 'C-E segue agendado (YES não é postulação)', ce);
  });

  run('R01-POST-ANTES postulou antes do C-L1', async () => {
    scenario('R01-POST-ANTES', 'Postulou (portal) depois do C0 e antes do C-L1 → C-L1/C-L2/C-E cancelados; R02 abre (cadastro incompleto)', DAY_TZ, 'es-AR');
    const c = await convite(DAY_TZ, 'AR');
    await fire(c.r01, 'C0');
    await pool.query(`INSERT INTO worker_job_applications (worker_id, job_posting_id, application_funnel_stage, source) VALUES ($1, $2, 'INVITED', 'portal') ON CONFLICT DO NOTHING`, [c.workerId, c.jobId]);
    await applicationCreated(c as Case);
    const st = await statuses(c.r01, ['C_L1', 'C_L2', 'C_E']);
    check('cancelamento', st === 'C_E/EMAIL:CANCELLED C_E/WHATSAPP:CANCELLED C_L1/EMAIL:CANCELLED C_L1/WHATSAPP:CANCELLED C_L2/EMAIL:CANCELLED C_L2/WHATSAPP:CANCELLED', 'C-L1, C-L2, C-E CANCELLED nos 2 meios', st);
    check('fim R01', (await endOf(c.r01)) === 'STOPPED_BY_EVENT', 'STOPPED_BY_EVENT', await endOf(c.r01));
    const before = await outboxCount(c.workerId);
    const cl1 = (await stepOf(c.r01, 'C_L1', 'WHATSAPP'))!;
    await fireRaw(cl1.id);
    const after = await outboxCount(c.workerId);
    check('disparo de passo cancelado', after === before, 'task velha do C-L1 não gera outbox', `outbox ${before} → ${after}`);
    check('R02 abriu', (await inst(c.workerId, 'R02_PENDING_PROFILE')).length === 1, '1 R02', String((await inst(c.workerId, 'R02_PENDING_PROFILE')).length));
  });

  run('R01-POST-DEPOIS postulou depois do C-L2', async () => {
    scenario('R01-POST-DEPOIS', 'Postulou depois do C-L2 → só o C-E é cancelado', DAY_TZ, 'es-AR');
    const c = await convite(DAY_TZ, 'AR');
    for (const code of ['C0', 'C_L1', 'C_L2']) await fire(c.r01, code, { media: ['WHATSAPP'] });
    await pool.query(`INSERT INTO worker_job_applications (worker_id, job_posting_id, application_funnel_stage, source) VALUES ($1, $2, 'INVITED', 'portal') ON CONFLICT DO NOTHING`, [c.workerId, c.jobId]);
    await applicationCreated(c as Case);
    const st = await statuses(c.r01, ['C_E']);
    check('C-E', st === 'C_E/EMAIL:CANCELLED C_E/WHATSAPP:CANCELLED', 'C-E CANCELLED nos 2 meios', st);
  });

  run('R01-DEC-C0 declinou antes do C-L1', async () => {
    scenario('R01-DEC-C0', 'Declinar no C0 (botão) → R pede motivo; resto cancelado; motivo pelo dígito "2"', DAY_TZ, 'es-AR');
    const c = await convite(DAY_TZ, 'AR');
    await fire(c.r01, 'C0', { media: ['WHATSAPP'] });
    const t = new Date();
    check('inbound DECLINE', (await replyTo(c.phone, await stepOf(c.r01, 'C0', 'WHATSAPP'), { ButtonPayload: 'REGUA_DECLINE' })) === 200, 'HTTP 200', 'ok');
    await snapshot(c.r01);
    for (const m of ['WHATSAPP', 'EMAIL']) timing(c.r01, 'R', m, windowNext(t, DAY_TZ), 'R imediato ao declinar', 30_000);
    const st = await statuses(c.r01, ['C0', 'C_L1', 'C_L2', 'C_E']);
    check('cancelamento', !/C_L1\/\w+:SCHEDULED|C_L2\/\w+:SCHEDULED|C_E\/\w+:SCHEDULED/.test(st), 'C-L1/C-L2/C-E cancelados (C0 e-mail ainda agendado também cai)', st);
    await fire(c.r01, 'R');
    const st2 = await replyTo(c.phone, await stepOf(c.r01, 'R', 'WHATSAPP'), { Body: '2' });
    const { rows } = await pool.query(`SELECT r.reason FROM invite_decline_reasons r JOIN worker_job_application_stage_history h ON h.id = r.stage_history_id JOIN worker_job_applications a ON a.id = h.application_id WHERE a.worker_id = $1`, [c.workerId]);
    check('motivo "2"', st2 === 200 && rows.map((r) => r.reason).join() === 'DISTANCIA', 'invite_decline_reasons = DISTANCIA', `HTTP ${st2} · ${rows.map((r) => r.reason).join() || '(nada)'}`);
    check('fim R01', (await endOf(c.r01)) === 'STOPPED_BY_EVENT', 'STOPPED_BY_EVENT após o R', await endOf(c.r01));
    // desinteresse < 30 d: nova vaga para o mesmo AT
    const j2 = await vaga(c.base, DAY_TZ);
    await processEvent('vacancy.created', { jobPostingId: j2 });
    const [r2] = await inst(c.workerId, 'R01_INVITE', j2);
    if (!r2) { check('desinteresse < 30 d', true, 'nenhum C0 (nem instância) para a nova vaga', 'sem R01 na vaga 2'); return; }
    await snapshot(r2.id);
    await fire(r2.id, 'C0', { expectStatus: 'SKIPPED' });
    const s = (await stepOf(r2.id, 'C0', 'WHATSAPP'))!;
    check('desinteresse < 30 d (motivo)', /DECLIN|30|DISINTEREST/i.test(s.skip_reason ?? ''), 'C0 da vaga 2 SKIPPED por declínio < 30 d', `${s.status}/${s.skip_reason}`);
  });

  run('R01-DEC-CL1 declinou depois do C-L1', async () => {
    scenario('R01-DEC-CL1', 'Declinar no C-L1 (botão) → R; motivo pelo botão REGUA_REASON_HORARIO', DAY_TZ, 'es-AR');
    const c = await convite(DAY_TZ, 'AR');
    for (const code of ['C0', 'C_L1']) await fire(c.r01, code, { media: ['WHATSAPP'] });
    await replyTo(c.phone, await stepOf(c.r01, 'C_L1', 'WHATSAPP'), { ButtonPayload: 'REGUA_DECLINE' });
    await snapshot(c.r01);
    const st = await statuses(c.r01, ['C_L2', 'C_E']);
    check('cancelamento', !/SCHEDULED/.test(st), 'C-L2/C-E cancelados', st);
    await fire(c.r01, 'R');
    const st2 = await replyTo(c.phone, await stepOf(c.r01, 'R', 'WHATSAPP'), { ButtonPayload: 'REGUA_REASON_HORARIO' });
    const { rows } = await pool.query(`SELECT r.reason FROM invite_decline_reasons r JOIN worker_job_application_stage_history h ON h.id = r.stage_history_id JOIN worker_job_applications a ON a.id = h.application_id WHERE a.worker_id = $1`, [c.workerId]);
    check('motivo botão', st2 === 200 && rows.map((r) => r.reason).join() === 'HORARIO', 'invite_decline_reasons = HORARIO', `HTTP ${st2} · ${rows.map((r) => r.reason).join() || '(nada)'}`);
  });

  run('R01-DEC-EMAIL declinou pelo link do e-mail do C-L2', async () => {
    scenario('R01-DEC-EMAIL', 'Declinar pelo link do e-mail do C-L2 (POST /regua/acao) → R; C-E cancelado', DAY_TZ, 'es-AR');
    const c = await convite(DAY_TZ, 'AR');
    for (const code of ['C0', 'C_L1', 'C_L2']) await fire(c.r01, code, { media: ['EMAIL'] });
    const em = (await stepOf(c.r01, 'C_L2', 'EMAIL'))!;
    const t = new HmacActionTokens(LINK_SECRET).issue(em.id, 'declinar', new Date());
    const res = await api.post('/regua/acao', new URLSearchParams({ t }).toString(), { ...FORM, validateStatus: () => true });
    check('POST /regua/acao declinar', res.status === 200, 'HTTP 200', String(res.status));
    await snapshot(c.r01);
    const st = await statuses(c.r01, ['C_E']);
    check('C-E', !/SCHEDULED/.test(st), 'C-E cancelado', st);
    await fire(c.r01, 'R');
  });

  run('R01-RAIO fora do raio', async () => {
    scenario('R01-RAIO', 'AT compatível fora do raio (20 km) → sem mensagem, só sinal "contato manual"', DAY_TZ, 'es-AR');
    const base = newBase();
    const j = await vaga(base, DAY_TZ);
    const w = await worker(base, DAY_TZ, 'AR', 20);
    await processEvent('vacancy.created', { jobPostingId: j });
    const all = await inst(w.workerId, 'R01_INVITE', j);
    const st = all[0] ? await steps(all[0].id) : [];
    const sig = all[0] ? (await signals(all[0].id)).map((s) => s.kind).join() : '';
    check('fora do raio', all.length === 1 && st.length === 0 && sig === 'MANUAL_OUT_OF_RADIUS' && (await outboxCount(w.workerId)) === 0,
      '1 instância encerrada, 0 passos, sinal MANUAL_OUT_OF_RADIUS, 0 outbox', `instâncias ${all.length} · passos ${st.length} · sinais ${sig || '(nenhum)'}`);
  });

  run('R01-BAJA opt-out por texto', async () => {
    scenario('R01-BAJA', 'AT responde "BAJA" depois do C0 → nada mais sai (C-L1 SKIPPED nos 2 meios)', DAY_TZ, 'es-AR');
    const c = await convite(DAY_TZ, 'AR');
    await fire(c.r01, 'C0', { media: ['WHATSAPP'] });
    const st = await replyTo(c.phone, undefined, { Body: 'BAJA' });
    const { rows } = await pool.query(`SELECT count(*) n FROM messaging_opt_out WHERE worker_id = $1 AND opted_in_at IS NULL`, [c.workerId]);
    check('opt-out gravado', st === 200 && Number(rows[0].n) === 1, 'messaging_opt_out 1 linha', `HTTP ${st} · ${rows[0].n}`);
    const n0 = await outboxCount(c.workerId);
    await fire(c.r01, 'C_L1', { expectStatus: 'SKIPPED' });
    const s = (await stepOf(c.r01, 'C_L1', 'WHATSAPP'))!;
    check('motivo do skip', /OPT/i.test(s.skip_reason ?? '') && (await outboxCount(c.workerId)) === n0, 'SKIPPED/OPTED_OUT e 0 outbox novo', `${s.skip_reason} · outbox ${n0}→${await outboxCount(c.workerId)}`);
  });

  run('R01-SAIR opt-out pt-BR', async () => {
    scenario('R01-SAIR', 'AT responde "SAIR" (palavra do rodapé pt-BR) depois do C-L1 → C-L2 SKIPPED', DAY_TZ, 'es-AR');
    const c = await convite(DAY_TZ, 'AR');
    await fire(c.r01, 'C0', { media: ['WHATSAPP'] });
    await fire(c.r01, 'C_L1', { media: ['WHATSAPP'] });
    await replyTo(c.phone, undefined, { Body: 'SAIR' });
    await fire(c.r01, 'C_L2', { expectStatus: 'SKIPPED' });
    await fire(c.r01, 'C_E', { expectStatus: 'SKIPPED' });
  });

  run('R01-FECHOU vaga fechada', async () => {
    scenario('R01-FECHOU', 'Vaga fechada (vacancy.closed) depois do C0 → C-E antecipado para agora; C-L1/C-L2 cancelados', DAY_TZ, 'es-AR');
    const c = await convite(DAY_TZ, 'AR');
    await fire(c.r01, 'C0', { media: ['WHATSAPP'] });
    const t = new Date();
    await processEvent('vacancy.closed', { vacancyId: c.jobId, status: 'CLOSED', closedAt: t.toISOString() });
    const st = await statuses(c.r01, ['C_L1', 'C_L2']);
    check('cancelamento', !/SCHEDULED/.test(st), 'C-L1/C-L2 cancelados', st);
    const ce = (await stepOf(c.r01, 'C_E', 'WHATSAPP'))!;
    check('C-E antecipado', Math.abs(+ce.due_at - +windowNext(t, DAY_TZ)) < 30_000, `C-E agora (${fmtLocal(t, DAY_TZ)})`, fmtLocal(ce.due_at, DAY_TZ));
    plan.get(c.r01)!.delete('C_E/WHATSAPP'); plan.get(c.r01)!.delete('C_E/EMAIL'); await snapshot(c.r01);
    await fire(c.r01, 'C_E');
  });

  run('R01-TEXTO texto livre', async () => {
    scenario('R01-TEXTO', 'Texto livre ("hola, una consulta") depois do C0 → NOT_MINE: a régua não muda', DAY_TZ, 'es-AR');
    const c = await convite(DAY_TZ, 'AR');
    await fire(c.r01, 'C0', { media: ['WHATSAPP'] });
    const before = await statuses(c.r01, ['C0', 'C_L1', 'C_L2', 'C_E', 'R', 'C_L2_YES']);
    const st = await replyTo(c.phone, await stepOf(c.r01, 'C0', 'WHATSAPP'), { Body: 'hola, una consulta sobre el horario' });
    const after = await statuses(c.r01, ['C0', 'C_L1', 'C_L2', 'C_E', 'R', 'C_L2_YES']);
    check('texto livre', st === 200 && before === after, 'passos iguais antes/depois', `HTTP ${st} · ${before === after ? 'iguais' : `${before} → ${after}`}`);
  });

  // ====================== RÉGUA 02 ======================
  run('R02-1 uma vaga, es-AR, ligação feita → F', async () => {
    scenario('R02-1', 'Cadastro pendente, 1 vaga: T1 → T1b → T2 → T3 (sinal "Ligar") → "Ligação feita" → F', DAY_TZ, 'es-AR');
    const c = await newProfileCase(DAY_TZ, 'AR', false);
    await applicationCreated(c);
    const [r] = await inst(c.workerId, 'R02_PENDING_PROFILE');
    cur.t0 = r.started_at; await snapshot(r.id);
    const t1 = windowNext(r.started_at, DAY_TZ);
    for (const m of ['WHATSAPP', 'EMAIL']) {
      timing(r.id, 'T1', m, t1, 'T1 imediato');
      timing(r.id, 'T1B', m, windowNext(new Date(+t1 + 30 * MIN), DAY_TZ), 'T1b +30 min');
      timing(r.id, 'T2', m, windowNext(new Date(+t1 + 240 * MIN), DAY_TZ), 'T2 +4 h');
    }
    timing(r.id, 'T3', 'TIMER', new Date(+t1 + 24 * HOUR), 'T3 +24 h (sinal "Ligar", sem mensagem)');
    check('T1 variante', plan.get(r.id)!.get('T1/WHATSAPP')!.variant === 'NONE', 'NONE (1 vaga)', plan.get(r.id)!.get('T1/WHATSAPP')!.variant);
    for (const code of ['T1', 'T1B', 'T2']) await fire(r.id, code);
    const t3 = (await stepOf(r.id, 'T3', 'TIMER'))!;
    await fireRaw(t3.id);
    const t3Due = (await stepOf(r.id, 'T3', 'TIMER'))!.due_at; // a simulação "faz o T3 vencer agora": o teto do F conta do vencimento real do T3
    note(`T3 venceu na simulação em ${fmtLocal(t3Due, DAY_TZ)} (em produção vence em T0 + 24 h); o teto do F é contado a partir dele: T3 + 48 h = T0 + 72 h em produção.`);
    const sig = await signals(r.id);
    check('sinal T3', sig.map((s) => s.kind).join() === 'CALL_PROFILE', 'CALL_PROFILE', sig.map((s) => s.kind).join() || '(nenhum)');
    await snapshot(r.id);
    timing(r.id, 'F', 'WHATSAPP', windowNext(new Date(+t3Due + 48 * HOUR), DAY_TZ), 'F teto: vencimento do T3 + 48 h sem "Ligação feita" (SUP-3)', 30_000);
    const tCall = new Date();
    const res = await api.post(`/api/admin/vacancies/${c.jobId}/regua-signals/${sig[0].id}/resolve`, { resolution: 'CALL_DONE' }, { ...auth, validateStatus: () => true });
    check('"Ligação feita"', res.status === 200, 'HTTP 200', String(res.status));
    const f = (await stepOf(r.id, 'F', 'WHATSAPP'))!;
    check('F após ligação', Math.abs(+f.due_at - +windowNext(new Date(+tCall + 24 * HOUR), DAY_TZ)) < 30_000, `F = ligação + 24 h (${fmtLocal(windowNext(new Date(+tCall + 24 * HOUR), DAY_TZ), DAY_TZ)})`, fmtLocal(f.due_at, DAY_TZ));
    plan.get(r.id)!.delete('F/WHATSAPP'); await snapshot(r.id);
    await fire(r.id, 'F');
    check('fim R02', (await endOf(r.id)) === 'SEQUENCE_FINISHED', 'SEQUENCE_FINISHED após o F', await endOf(r.id));
  });

  run('R02-2 duas vagas pt-BR + cadastro completo → R03', async () => {
    scenario('R02-2', 'Cadastro pendente com 2 vagas: T1 multi (lista de vagas); cadastro completo fecha a R02 e abre a R03 nas 2 vagas (SUP-37)', DAY_TZ, 'es-AR');
    const c = await newProfileCase(DAY_TZ, 'AR', false, 2);
    await applicationCreated(c, c.jobIds[0]);
    await applicationCreated(c, c.jobIds[1]); // 2ª postulação com a régua aberta: entra na lista, sem reiniciar
    const all = await inst(c.workerId, 'R02_PENDING_PROFILE');
    check('nº de R02', all.length === 1, '1 R02 por AT', String(all.length));
    const r = all[0];
    cur.t0 = r.started_at; await snapshot(r.id);
    timing(r.id, 'T1', 'WHATSAPP', windowNext(r.started_at, DAY_TZ), 'T1 imediato');
    const v = plan.get(r.id)!.get('T1/WHATSAPP')!.variant;
    note(`As 2 candidaturas existiam antes do 1º application.created; o 2º application.created (régua já aberta) não abriu outra R02 nem mensagem nova. Variante gravada no T1: ${v}.`);
    check('T1 variante (2 vagas)', v === 'MULTI', 'MULTI (fonte: "2 ou mais vagas")', v);
    await fire(r.id, 'T1', { varChecks: (vv) => (vv.lista_vagas && !(vv.lista_vagas.includes('vaga')) ? ['lista_vagas sem os títulos'] : []) });
    await fire(r.id, 'T1B', { media: ['WHATSAPP'] });
    await completeWorkerProfile(pool, c.workerId, 'validated');
    await pool.query(`UPDATE workers SET phone = $2 WHERE id = $1`, [c.workerId, c.phone]);
    await processEvent('worker.registration_completed', { workerId: c.workerId });
    check('fim R02', (await endOf(r.id)) === 'STOPPED_BY_EVENT', 'STOPPED_BY_EVENT', await endOf(r.id));
    const st = await statuses(r.id, ['T1B', 'T2', 'T3']);
    check('pendentes da R02', !/SCHEDULED/.test(st), 'T1b-e-mail/T2/T3 cancelados', st);
    const r03 = await inst(c.workerId, 'R03_PRESCREENING');
    check('R03 aberta', r03.length === 2, '2 R03 (uma por vaga)', String(r03.length));
    for (const i of r03) { await snapshot(i.id); await fire(i.id, 'P0', { media: ['WHATSAPP', 'EMAIL'] }); }
  });

  // ====================== RÉGUA 03 ======================
  let r04Case: Case | null = null;
  let booked: Date | null = null;
  run('R03-1 sequência completa sem concluir, es-AR', async () => {
    scenario('R03-1', 'Pré-screening sem resposta: P0 → P-L1 → P-L2 → P-L3 (A) → P-L4 → P-E; sinais +24 h e +48 h', DAY_TZ, 'es-AR');
    const c = await newProfileCase(DAY_TZ, 'AR', 'complete');
    await applicationCreated(c);
    const [r] = await inst(c.workerId, 'R03_PRESCREENING');
    if (!r) throw new Error('R03 não abriu');
    cur.t0 = r.started_at; await snapshot(r.id);
    const at = (min: number) => windowNext(new Date(+r.started_at + min * MIN), DAY_TZ);
    for (const m of ['WHATSAPP', 'EMAIL']) {
      timing(r.id, 'P0', m, at(0), 'P0 imediato');
      timing(r.id, 'P_L1', m, at(30), 'P-L1 +30 min');
      timing(r.id, 'P_L2', m, at(180), 'P-L2 +3 h');
      timing(r.id, 'P_L3', m, at(1440), 'P-L3 +24 h');
      timing(r.id, 'P_L4', m, at(4320), 'P-L4 +72 h');
      timing(r.id, 'P_E', m, at(5760), 'P-E +4 dias');
    }
    timing(r.id, 'P_SIG_24H', 'TIMER', new Date(+r.started_at + 24 * HOUR), '+24 h sinal contato');
    timing(r.id, 'P_SIG_48H', 'TIMER', new Date(+r.started_at + 48 * HOUR), '+48 h sinal Bloqueados');
    const v = plan.get(r.id)!.get('P_L3/WHATSAPP')?.variant;
    check('P-L3 variante', v === 'A', 'A (só falta o questionário)', String(v));
    for (const code of ['P0', 'P_L1', 'P_L2', 'P_L3']) await fire(r.id, code);
    for (const code of ['P_SIG_24H', 'P_SIG_48H']) await fireRaw((await stepOf(r.id, code, 'TIMER'))!.id);
    const sig = (await signals(r.id)).map((s) => s.kind).join();
    check('sinais R03', sig === 'CALL_PRESCREENING,BLOCKED_PRESCREENING', 'CALL_PRESCREENING, BLOCKED_PRESCREENING', sig || '(nenhum)');
    for (const code of ['P_L4', 'P_E']) await fire(r.id, code);
    check('fim R03', (await endOf(r.id)) === 'SEQUENCE_FINISHED', 'SEQUENCE_FINISHED após o P-E', await endOf(r.id));
  });

  run('R03-B P-L3 variante B', async () => {
    scenario('R03-B', 'P-L3 variante B (falta documento, R02 fechada) — só WhatsApp; e-mail é o "reforço" único', DAY_TZ, 'es-AR');
    const c = await newProfileCase(DAY_TZ, 'AR', 'completeWithEmptyUrl');
    await applicationCreated(c);
    const [r] = await inst(c.workerId, 'R03_PRESCREENING');
    if (!r) throw new Error('R03 não abriu');
    cur.t0 = r.started_at; await snapshot(r.id);
    const v = plan.get(r.id)!.get('P_L3/WHATSAPP')?.variant;
    check('P-L3 variante', v === 'B', 'B (falta documento)', String(v));
    await fire(r.id, 'P_L3');
  });

  run('R03-OK concluiu → OK + cancela lembretes + R04/S0', async () => {
    scenario('R03-OK', 'Questionário concluído depois do P-L1 → OK; P-L2…P-E e sinais cancelados; R04 abre com S0', DAY_TZ, 'es-AR');
    const c = await newProfileCase(DAY_TZ, 'AR', 'complete', 1, true);
    await pool.query(`UPDATE worker_job_applications SET application_funnel_stage = 'COMPLETED', source = 'talentum' WHERE worker_id = $1`, [c.workerId]);
    await applicationCreated(c);
    const [r] = await inst(c.workerId, 'R03_PRESCREENING');
    if (!r) throw new Error('R03 não abriu');
    cur.t0 = r.started_at; await snapshot(r.id);
    await fire(r.id, 'P0', { media: ['WHATSAPP'] });
    await fire(r.id, 'P_L1', { media: ['WHATSAPP'] });
    const t = new Date();
    await deliverPrescreening(c, 'COMPLETED');
    const st = await statuses(r.id, ['P_L2', 'P_L3', 'P_L4', 'P_E', 'P_SIG_24H', 'P_SIG_48H']);
    check('cancelamento', !/SCHEDULED/.test(st), 'P-L2…P-E e sinais CANCELLED', st);
    await snapshot(r.id);
    for (const m of ['WHATSAPP', 'EMAIL']) timing(r.id, 'OK', m, windowNext(t, DAY_TZ), 'OK imediato ao concluir', 30_000);
    await fire(r.id, 'OK');
    check('fim R03', (await endOf(r.id)) === 'SEQUENCE_FINISHED', 'SEQUENCE_FINISHED', await endOf(r.id));
    const [r4] = await inst(c.workerId, 'R04_ENCUADRE');
    if (!r4) throw new Error('R04 não abriu');
    await snapshot(r4.id);
    for (const m of ['WHATSAPP', 'EMAIL']) timing(r4.id, 'S0', m, windowNext(t, DAY_TZ), 'S0 ao concluir', 30_000);
    await fire(r4.id, 'S0');
    r04Case = c;
  });

  // ====================== RÉGUA 04 ======================
  run('R04-1 S2 → S2r → dígito "3" → S3 → S4 24 h / 15 min', async () => {
    scenario('R04-1', 'QUALIFIED → S2 (3 horários) → S2r sem escolha → AT digita "3" → S3 → S4 −24 h e −15 min', DAY_TZ, 'es-AR');
    const c = r04Case;
    if (!c) throw new Error('sem caso do R03-OK');
    const [r4] = await inst(c.workerId, 'R04_ENCUADRE');
    cur.t0 = r4.started_at;
    const t = new Date();
    await deliverPrescreening(c, 'ANALYZED', 'QUALIFIED');
    await snapshot(r4.id);
    const s2 = plan.get(r4.id)!.get('S2/WHATSAPP');
    for (const m of ['WHATSAPP', 'EMAIL']) {
      timing(r4.id, 'S2', m, windowNext(t, DAY_TZ), 'S2 ao veredito', 30_000);
      if (s2) timing(r4.id, 'S2R', m, businessAfter(s2.due_at, 240, DAY_TZ), 'S2r +4 h úteis após o S2 (SUP-2)');
    }
    if (s2) timing(r4.id, 'S2_END', 'TIMER', new Date(+s2.due_at + 24 * HOUR), 'fim sem escolha: S2 + 24 h');
    const slots = (s2?.offered_slots ?? []) as Date[];
    check('3 horários', slots.length === 3, '3 horários oferecidos', `${slots.length}: ${slots.map((d) => fmtLocal(d, DAY_TZ)).join(', ')}`);
    const horas = (v: Record<string, string>) => [1, 2, 3].flatMap((n) => {
      const want = DateTime.fromJSDate(slots[n - 1], { zone: DAY_TZ }).toFormat('HH:mm');
      return v[`hora_${n}`] && v[`hora_${n}`] !== want ? [`hora_${n}=${v[`hora_${n}`]} ≠ ${want}`] : [];
    });
    await fire(r4.id, 'S2', { varChecks: horas });
    await fire(r4.id, 'S2R', { varChecks: horas });
    const tPick = new Date();
    const st = await replyTo(c.phone, undefined, { Body: '3' });
    check('dígito "3"', st === 200, 'HTTP 200', String(st));
    const { rows: ev } = await pool.query(`SELECT starts_at FROM enquadre_events WHERE job_posting_id = $1`, [c.jobId]);
    check('encuadre criado no horário 3', ev.length === 1 && +ev[0].starts_at === +slots[2], fmtLocal(slots[2], DAY_TZ), ev.map((e) => fmtLocal(e.starts_at, DAY_TZ)).join() || '(nenhum)');
    const st2 = await statuses(r4.id, ['S2R', 'S2_END']);
    check('S2r/S2_END', !/SCHEDULED/.test(st2), 'S2_END cancelado', st2);
    await snapshot(r4.id);
    const startsAt = slots[2];
    booked = startsAt;
    for (const m of ['WHATSAPP', 'EMAIL']) {
      timing(r4.id, 'S3', m, windowNext(tPick, DAY_TZ), 'S3 imediato à escolha', 30_000);
      timing(r4.id, 'S4_24H', m, +startsAt - 24 * HOUR > +tPick ? new Date(+startsAt - 24 * HOUR) : null, +startsAt - 24 * HOUR > +tPick ? 'S4 24 h antes' : 'S4 24 h NÃO sai (marcado com < 24 h)');
      timing(r4.id, 'S4_15M', m, new Date(+startsAt - 15 * MIN), 'S4 15 min antes (sem janela 8–21 h, DF-10)');
    }
    const hora = (v: Record<string, string>) => {
      const want = DateTime.fromJSDate(startsAt, { zone: DAY_TZ }).toFormat('HH:mm');
      return v.hora && v.hora !== want ? [`hora=${v.hora} ≠ ${want}`] : [];
    };
    await fire(r4.id, 'S3', { varChecks: hora });
    if (await stepOf(r4.id, 'S4_24H', 'WHATSAPP')) await fire(r4.id, 'S4_24H', { varChecks: hora });
    await fire(r4.id, 'S4_15M', { varChecks: hora });
  });

  run('R04-2 no-show → S4b → "2" → S3/S4 de reagendamento', async () => {
    scenario('R04-2', 'Escolheu o horário 1 (botão), não compareceu → S4b com 3 novos horários → responde "2" → S3/S4 do reagendamento', DAY_TZ, 'es-AR');
    const c = await newProfileCase(DAY_TZ, 'AR', 'complete', 1, true);
    await pool.query(`UPDATE worker_job_applications SET application_funnel_stage = 'COMPLETED', source = 'talentum' WHERE worker_id = $1`, [c.workerId]);
    await deliverPrescreening(c, 'COMPLETED');
    await deliverPrescreening(c, 'ANALYZED', 'QUALIFIED');
    const [r4] = await inst(c.workerId, 'R04_ENCUADRE');
    if (!r4) throw new Error('R04 não abriu');
    cur.t0 = r4.started_at; await snapshot(r4.id);
    await fire(r4.id, 'S2');
    check('botão SLOT_1', (await replyTo(c.phone, await stepOf(r4.id, 'S2', 'WHATSAPP'), { ButtonPayload: 'REGUA_SLOT_1' })) === 200, 'HTTP 200', 'ok');
    const { rows: [ev] } = await pool.query(`SELECT id FROM enquadre_events WHERE job_posting_id = $1`, [c.jobId]);
    if (!ev) throw new Error('encuadre não foi criado');
    const space = `sim-${RUN}-${seq}`;
    await pool.query(`UPDATE enquadre_events SET starts_at = now() - interval '3 hours', ends_at = now() - interval '2 hours', conference_ended_at = now() - interval '2 hours', meet_space_name = $2 WHERE id = $1`, [ev.id, `spaces/${space}`]);
    const rec = `conferenceRecords/${TAG}-${seq}`;
    meet.setRecords(space, [{ name: rec, startTime: new Date(Date.now() - 3 * HOUR), endTime: new Date(Date.now() - 2 * HOUR) }]);
    meet.setParticipants(rec, []);
    const offered = ((await stepOf(r4.id, 'S2', 'WHATSAPP'))!.offered_slots ?? []) as Date[];
    const fresh = [offered[1], offered[2], offered[0]];
    const handle = new HandleReguaEventUseCase({ repo: new PgReguaRepository(pool), scheduler: { schedule: async () => undefined, cancel: async () => undefined }, clock: { now: () => new Date() }, facts: new PgReguaFactsReader(pool) });
    const t = new Date();
    await new EnquadrePresenceService({ db: pool, meet, log: capturingLogger().log, regua: createReguaPresenceHandler({ handle, freeSlots: async () => fresh }) }).runOnce();
    await snapshot(r4.id);
    for (const m of ['WHATSAPP', 'EMAIL']) timing(r4.id, 'S4B', m, windowNext(t, DAY_TZ), 'S4b ao detectar ausência', 30_000);
    const s4b = plan.get(r4.id)!.get('S4B/WHATSAPP');
    if (s4b) timing(r4.id, 'S4B_END', 'TIMER', new Date(+s4b.due_at + 24 * HOUR), 'fim sem resposta: S4b + 24 h');
    const st0 = await statuses(r4.id, ['S4_24H', 'S4_15M']);
    check('S4 do encuadre faltado', !/SCHEDULED/.test(st0), 'S4 24 h / 15 min cancelados', st0 || '(nenhum)');
    await fire(r4.id, 'S4B');
    const tPick = new Date();
    check('dígito "2" no S4b', (await replyTo(c.phone, undefined, { Body: '2' })) === 200, 'HTTP 200', 'ok');
    await snapshot(r4.id);
    note(`Diagnóstico pós-"2": passos ${(await steps(r4.id)).map((x) => `${x.step_code}/${x.medium}:${x.status}${x.skip_reason ? `/${x.skip_reason}` : ''}`).join(', ')} · sinais ${(await signals(r4.id)).map((x) => x.kind).join(',') || '(nenhum)'} · encuadres ${(await pool.query(`SELECT starts_at FROM enquadre_events WHERE job_posting_id = $1 ORDER BY starts_at`, [c.jobId])).rows.map((e) => fmtLocal(e.starts_at, DAY_TZ)).join(', ')} · S2 ofereceu ${offered.map((d) => fmtLocal(d, DAY_TZ)).join(', ')} · S4b ofereceu ${fresh.map((d) => fmtLocal(d, DAY_TZ)).join(', ')} · horário reservado no R04-1 (mesma recrutadora): ${booked ? fmtLocal(booked, DAY_TZ) : '—'}`);
    const first = !!(await stepOf(r4.id, 'S3_RE', 'WHATSAPP'));
    check('escolha "2" no S4b SEM o recrutador ter encerrado o encuadre faltado', first, 'S3_RE agendado (fonte: S4b oferece novo horário)',
      first ? 'S3_RE agendado' : 'nada agendado, nenhuma mensagem ao AT, nenhum sinal; API loga reguaReply:EnquadreWorkerNotAvailableError');
    if (!first) {
      // o que o e2e regua-r04-ramos faz: o recrutador encerra o encuadre faltado (participação liberada) e o AT responde de novo
      await pool.query(`UPDATE enquadre_event_participants SET released_at = now(), release_kind = 'closed', outcome = 'returned' WHERE event_id = $1 AND worker_id = $2`, [ev.id, c.workerId]);
      await pool.query(`UPDATE enquadre_events SET status = 'closed', closed_at = now(), closed_by_uid = $2 WHERE id = $1`, [ev.id, hostUid]);
      const st = await replyTo(c.phone, undefined, { Body: '2' });
      const ok2 = !!(await stepOf(r4.id, 'S3_RE', 'WHATSAPP'));
      check('"2" de novo, depois de o recrutador encerrar o encuadre faltado', ok2, 'S3_RE agendado', `HTTP ${st} · S3_RE ${ok2 ? 'agendado' : 'NÃO agendado'}`);
      await snapshot(r4.id);
    }
    const startsAt = fresh[1];
    for (const m of ['WHATSAPP', 'EMAIL']) {
      timing(r4.id, 'S3_RE', m, windowNext(tPick, DAY_TZ), 'S3 (reagendado) imediato à escolha', 60_000);
      timing(r4.id, 'S4_15M_RE', m, new Date(+startsAt - 15 * MIN), 'S4 15 min antes do novo horário');
    }
    check('S4B_END', (await statuses(r4.id, ['S4B_END'])) === 'S4B_END/TIMER:CANCELLED', 'CANCELLED', await statuses(r4.id, ['S4B_END']));
    const hora = (v: Record<string, string>) => {
      const want = DateTime.fromJSDate(startsAt, { zone: DAY_TZ }).toFormat('HH:mm');
      return v.hora && v.hora !== want ? [`hora=${v.hora} ≠ ${want} (horário 2 do S4b)`] : [];
    };
    await fire(r4.id, 'S3_RE', { varChecks: hora });
    if (await stepOf(r4.id, 'S4_24H_RE', 'WHATSAPP')) await fire(r4.id, 'S4_24H_RE', { varChecks: hora });
    await fire(r4.id, 'S4_15M_RE', { varChecks: hora });
  });

  run('PT-BLOQ AT country BR', async () => {
    scenario('PT-BLOQ', 'AT com country BR (o único caminho para pt-BR pela DF-9): convite e cadastro pendente', DAY_TZ, 'pt-BR');
    const base = newBase();
    const j = await vaga(base, DAY_TZ);
    const w = await worker(base, DAY_TZ, 'BR', 3);
    await processEvent('vacancy.created', { jobPostingId: j });
    const r01 = await inst(w.workerId, 'R01_INVITE', j);
    check('R01 para AT BR', true, 'registro do que acontece', `instâncias R01: ${r01.length}`);
    await pool.query(`INSERT INTO worker_job_applications (worker_id, job_posting_id, application_funnel_stage, source) VALUES ($1, $2, 'INVITED', 'portal') ON CONFLICT DO NOTHING`, [w.workerId, j]);
    await applicationCreated({ ...w, jobId: j, jobIds: [j], sessionId: '', base });
    const [r] = await inst(w.workerId, 'R02_PENDING_PROFILE');
    if (!r) throw new Error('R02 não abriu');
    cur.t0 = r.started_at; await snapshot(r.id);
    await fire(r.id, 'T1', { expectStatus: 'SKIPPED' });
    const s1 = (await stepOf(r.id, 'T1', 'WHATSAPP'))!;
    check('motivo', s1.skip_reason === 'COUNTRY_BLOCKED', 'registro: pt-BR nunca sai pela API', `${s1.status}/${s1.skip_reason}`);
  });

  // ---------------- relatório ----------------
  function writeReport() {
    const L: string[] = [];
    const all = SCN.flatMap((s) => s.rows);
    const ok = all.filter((r) => r.ok === true).length;
    const bad = all.filter((r) => r.ok === false).length;
    const esc = (s: string) => s.replace(/\|/g, '\\|').replace(/\n/g, ' ');
    L.push('# Simulação dos fluxos da régua de comunicação (spec 123)', '');
    L.push(`Rodada: ${new Date().toISOString()} · stack \`regua123\` (API :8089, Postgres [::1]:5434/enlite_e2e) · código: origin/main do monorepo.`);
    L.push(`Fusos usados (a janela 8–21 h é do fuso da VAGA, DF-10; o relógio da API é o real): dia = \`${DAY_TZ}\`, fim de tarde = \`${EVENING_TZ}\`, noite = \`${NIGHT_TZ}\`.`);
    L.push('A coluna "hora local" é a hora no fuso da vaga do cenário: a regra 8–21 h é a mesma que vale para AR, então a hora local equivale à hora AR do mesmo cenário.', '');
    L.push('Como ler: linhas `(agenda)` conferem o `due_at` gravado no T0/evento contra um oráculo próprio (janela 8–21 h e "4 h úteis" por caminhada minuto a minuto); linhas com template conferem a mensagem que saiu (WhatsApp = linha do `messaging_outbox` renderizada contra o catálogo; e-mail = recomposto pelo mesmo composer) contra o bloco da fonte + SUP-39/SUP-40; linhas `—` conferem efeito (cancelamento, sinal, fim).', '');
    for (const s of SCN) {
      L.push(`## ${s.id} — ${s.title}`, '', `Fuso da vaga \`${s.tz}\` · idioma ${s.lang} · T0 ${s.t0 ? fmtLocal(s.t0, s.tz) : '—'}`, '');
      L.push('| t (offset desde T0) | hora local | passo | meio | template | texto que saiu (1ª linha + variáveis) | esperado (doc) | ✅/❌ |', '|---|---|---|---|---|---|---|---|');
      for (const r of s.rows) {
        const t = r.due && s.t0 ? fmtOffset(+r.due - +s.t0) : '—';
        const h = r.due ? fmtLocal(r.due, s.tz) : '—';
        L.push(`| ${t} | ${h} | ${r.step} | ${r.medium} | ${esc(r.template)} | ${esc(r.text).slice(0, 400)} | ${esc(r.expected)} | ${r.ok === null ? '—' : r.ok ? '✅' : `❌ ${esc(r.why ?? '')}`} |`);
      }
      for (const n of s.notes) L.push('', `> ${n}`);
      L.push('');
    }
    L.push('## Resumo', '', `- Cenários rodados: ${SCN.length}`, `- Verificações: ${ok + bad}`, `- ✅ ${ok}`, `- ❌ ${bad}`, '');
    L.push('## Divergências (bruto, por linha ❌)', '', ...(DIVERG.length ? DIVERG.map((d) => `- ${d}`) : ['- nenhuma']), '');
    fs.writeFileSync(OUT, L.join('\n'));
    // eslint-disable-next-line no-console
    console.log(`SIM RESUMO cenarios=${SCN.length} verificacoes=${ok + bad} ok=${ok} falha=${bad} → ${OUT}`);
  }
});
