import type { Pool } from 'pg';
import type { LinkAction } from '../domain/actionToken';
import type { ActionTokens } from '../application/actionPorts';
import type { Clock, PendingPrescreeningsReader, ReguaInstanceRow, ReguaMessage, ReguaMessageComposer, ReguaRepository, ReguaStepRow } from '../application/ports';
import { findTemplate, languageForCountry, resolveLocalidade, type Language, type ReguaTemplate, type WhatsAppTemplate } from './templates/reguaTemplateCatalog';
import { vacancyPrescreeningUrl, vacancyPublicUrl } from '../../../shared/utils/vacancyUrls';
import { vacancyEffectiveJoinSql, vacancyEffectiveScheduleSql } from '../../../shared/sql/vacancyEffectiveFieldsSql';
import { missingRequiredColumns } from './PgReguaPendingDocuments';
import {
  ENCUADRE_DURATION_MINUTES, PROFILE_SECTION, RECRUITER_TEAM, formatSlot, formatTurnos, pendingItemText, serviceLabel,
} from './reguaVariableFormat';

/** Nome do worker: token para o WhatsApp (o outbox resolve), texto para o e-mail (TokenService do outbox). */
export interface NameTokens {
  generate(workerId: string, field: string): Promise<string>;
  resolveVariables(variables: Record<string, string>): Promise<Record<string, string>>;
}

const LINK_VARS: Record<string, LinkAction> = { link_declinar: 'declinar', link_motivo: 'motivo', link_agendamento: 'agendar', link_baixa: 'baixa' };
const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
/** R03 steps with a grouped text (MULTI), for who has two or more questionnaires pending (spec 137). */
const GROUPED_STEPS: readonly string[] = ['P0', 'P_L1'];
const VAR = /\{([a-z_0-9]+)\}/g;
const DEFAULT_TZ = 'America/Argentina/Buenos_Aires';
const memo = <T>(load: () => Promise<T>): (() => Promise<T>) => {
  let p: Promise<T> | undefined;
  return () => (p ??= load());
};
type VacancyFacts = {
  localidade: string | null; codigo: string | null; caso: string | null; serviceCode: string | null;
  startDate: string | null; schedule: unknown; assignee: string | null; tz: string;
};

/**
 * Monta a mensagem do passo a partir do catálogo (T026-T028, T041b). TODA variável do catálogo tem fonte medida (SUP-32):
 * `sources` abaixo. Variável sem fonte, ou cujo fato não existe (vaga sem horário, sem evento, sem pendência), → null
 * (o caso de uso grava SKIPPED/NO_TEMPLATE): nunca sai texto com `{variavel}` crua nem com buraco para o prestador.
 */
/**
 * Chaves posicionais ("1".."n"), como a Content API da Twilio numera o template: o corpo cadastrado
 * (`scripts/regua-templates.ts` → `toContent`) troca `{x}` por `{{posição de x em vars}}`. Nome como
 * chave chegava vazio na Twilio ("Content Variables parameter is invalid", 18/12/2026).
 */
export function twilioVariables(tpl: WhatsAppTemplate, values: Record<string, string>): Record<string, string> {
  return Object.fromEntries(tpl.vars.map((v, i) => [String(i + 1), values[v]]));
}

export class PgReguaMessageComposer implements ReguaMessageComposer {
  constructor(
    private readonly pool: Pool,
    private readonly names: NameTokens,
    private readonly tokens: ActionTokens | null,
    private readonly clock: Clock,
    private readonly linkBase: string,
    private readonly vacancies: Pick<ReguaRepository, 'listWorkerVacancies'>,
    private readonly questionnaires: PendingPrescreeningsReader,
  ) {}

  async compose(input: { step: ReguaStepRow; instance: ReguaInstanceRow; country: string | null; linkToken: string | null }): Promise<ReguaMessage | null> {
    const { step, instance } = input;
    if (step.medium === 'TIMER') return null;
    const pending = memo(() => this.questionnaires.pendingPrescreenings(instance.workerId, instance.jobPostingId));
    const tpl = await this.template(step, instance, languageForCountry(input.country), pending);
    if (!tpl) return null;
    const text = tpl.medium === 'WHATSAPP' ? tpl.body : `${tpl.subject}\n${tpl.html}`;
    const needed = [...new Set([...text.matchAll(VAR)].map((m) => m[1]))];
    const values = await this.resolve(needed, step, instance, tpl.language, tpl.medium === 'EMAIL', pending);
    if (!values) return null;
    if (tpl.medium === 'WHATSAPP') return { medium: 'WHATSAPP', templateSlug: tpl.slug, variables: twilioVariables(tpl, values) };
    const fill = (s: string): string => s.replace(VAR, (_, v: string) => esc(values[v]));
    return { medium: 'EMAIL', subject: tpl.subject.replace(VAR, (_, v: string) => values[v]), html: fill(tpl.html) };
  }

  /** Counted when it is sent, not when it was scheduled: she may have answered or applied to another one in between. */
  private async template(step: ReguaStepRow, instance: ReguaInstanceRow, language: Language, pending: () => Promise<number>): Promise<ReguaTemplate | undefined> {
    const query = { stepCode: step.stepCode, medium: step.medium, language };
    const usual = findTemplate({ ...query, variant: step.variant });
    if (instance.regua !== 'R03_PRESCREENING' || !GROUPED_STEPS.includes(step.stepCode)) return usual;
    if ((await pending()) < 2) return usual;
    const grouped = findTemplate({ ...query, variant: 'MULTI' });
    // Until Meta approves it there is no row for the grouped slug and the outbox would refuse it: the usual text goes out.
    return grouped?.medium === 'WHATSAPP' && !(await this.isRegistered(grouped.slug)) ? usual : grouped;
  }

  private async isRegistered(slug: string): Promise<boolean> {
    const { rows } = await this.pool.query(`SELECT 1 FROM message_templates WHERE slug = $1 AND is_active = true AND content_sid IS NOT NULL`, [slug]);
    return rows.length > 0;
  }

  private async resolve(needed: string[], step: ReguaStepRow, instance: ReguaInstanceRow, language: Language, clearName: boolean, pending: () => Promise<number>): Promise<Record<string, string> | null> {
    const sources = this.sources(step, instance, language, clearName, pending);
    const out: Record<string, string> = {};
    for (const v of needed) {
      const value = await sources[v]?.();
      if (!value) return null;
      out[v] = value;
    }
    return out;
  }

  /** Variável → fonte (carregada só se o texto a pede; cada consulta roda no máximo 1x por mensagem). */
  private sources(step: ReguaStepRow, instance: ReguaInstanceRow, language: Language, clearName: boolean, pending: () => Promise<number>): Record<string, () => Promise<string | null>> {
    const list = memo(() => this.vacancies.listWorkerVacancies(instance.workerId));
    // SUP-35: a R02 é uma instância por AT (sem vaga); na variante de 1 vaga os fatos vêm da única vaga pendente. Com 2+ é ambíguo → sem fonte.
    const vacancy = memo(async () => this.vacancy(instance.jobPostingId ?? ((await list()).length === 1 ? (await list())[0].jobPostingId : null)));
    const recruiter = memo(async () => this.vacancy((await list())[0]?.jobPostingId ?? instance.jobPostingId));
    const missing = memo(() => missingRequiredColumns(this.pool, instance.workerId));
    const tz = async (): Promise<string> => (await vacancy())?.tz ?? DEFAULT_TZ;
    const event = memo(() => this.encuadreEvent(instance.workerId, instance.jobPostingId));
    const linkVar = (action: LinkAction) => async () => (this.tokens ? `${this.linkBase}/regua/acao?t=${this.tokens.issue(step.id, action, this.clock.now())}` : null);
    const slot = (n: number, part: 'data' | 'hora' | 'dia') => async () => {
      const at = step.offeredSlots?.[n - 1];
      return at ? formatSlot(at, await tz(), language)[part] : null;
    };
    const eventPart = (part: 'data' | 'hora') => async () => {
      const e = await event();
      return e ? formatSlot(e.startsAt, await tz(), language)[part] : null;
    };
    const slots = Object.fromEntries([1, 2, 3].flatMap((n) => (['data', 'hora', 'dia'] as const).map((p) => [`${p}_${n}`, slot(n, p)])));
    return {
      ...slots,
      nome: () => this.name(instance.workerId, clearName),
      localidade: async () => (await vacancy())?.localidade ?? null,
      codigo_vaga: async () => (await vacancy())?.codigo ?? null,
      codigo_caso: async () => (await vacancy())?.caso ?? null,
      tipo_servico: async () => serviceLabel((await vacancy())?.serviceCode ?? null, language),
      turnos: async () => formatTurnos((await vacancy())?.schedule, language),
      data_inicio: async () => (await vacancy())?.startDate ?? null,
      link_vaga: async () => (instance.jobPostingId ? vacancyPublicUrl(instance.jobPostingId) : null),
      link_prescreening: async () => (instance.jobPostingId ? vacancyPrescreeningUrl(instance.jobPostingId) : null),
      link_declinar: linkVar('declinar'),
      link_motivo: linkVar('motivo'),
      link_agendamento: linkVar('agendar'),
      link_baixa: linkVar('baixa'),
      item_pendente: async () => pendingItemText(await missing(), language),
      secao: async () => PROFILE_SECTION[language],
      lista_vagas: async () => (await list()).map((v) => v.title).join(', ') || null,
      n_vagas: async () => {
        const n = instance.regua === 'R03_PRESCREENING' ? await pending() : (await list()).length;
        return n > 0 ? String(n) : null;
      },
      nome_recrutador: async () => (await recruiter())?.assignee?.trim() || RECRUITER_TEAM[language], // SUP-20
      data: eventPart('data'),
      hora: eventPart('hora'),
      link_meet: async () => (await event())?.meetLink ?? null,
      duracao: async () => ENCUADRE_DURATION_MINUTES, // DF-15
    };
  }

  private async name(workerId: string, clear: boolean): Promise<string | null> {
    const token = await this.names.generate(workerId, 'worker_name');
    if (!clear) return token;
    const { nome } = await this.names.resolveVariables({ nome: token });
    return nome && !nome.startsWith('tk_') ? nome : null; // sem nome legível o e-mail não sai
  }

  /**
   * Fatos da vaga numa leitura só. CA-11: localidade = bairro, senão cidade, nunca o endereço completo. Código = `<caso>-<vaga>`
   * (mig 114). Serviço, início e horário são do serviço contratado quando a vaga nasce de um (nunca COALESCE com a cópia da vaga;
   * `vacancyEffectiveFieldsSql`), senão do paciente.
   */
  private async vacancy(jobPostingId: string | null): Promise<VacancyFacts | null> {
    if (!jobPostingId) return null;
    const { rows: [r] } = await this.pool.query<{
      neighborhood: string | null; city: string | null; case_number: number | null; vacancy_number: number | null; assignee: string | null;
      timezone: string | null; service_code: string | null; start_date: string | null; schedule: unknown;
    }>(
      `SELECT pa.neighborhood, pa.city, jp.case_number, jp.vacancy_number, jp.assignee, jp.timezone,
              CASE WHEN jp.contracted_service_id IS NOT NULL THEN pcs_eff.service_code ELSE p.service_type[1] END AS service_code,
              to_char(CASE WHEN jp.contracted_service_id IS NOT NULL THEN pcs_eff.start_date ELSE p.service_start_date END, 'DD/MM/YYYY') AS start_date,
              ${vacancyEffectiveScheduleSql('jp')} AS schedule
         FROM job_postings jp
         LEFT JOIN patient_addresses pa ON pa.id = jp.patient_address_id
         LEFT JOIN patients p ON p.id = jp.patient_id
         ${vacancyEffectiveJoinSql('jp')}
        WHERE jp.id = $1`,
      [jobPostingId],
    );
    if (!r) return null;
    return {
      localidade: resolveLocalidade(r),
      codigo: r.case_number != null && r.vacancy_number != null ? `${r.case_number}-${r.vacancy_number}` : null,
      caso: r.case_number != null ? String(r.case_number) : null,
      serviceCode: r.service_code, startDate: r.start_date, schedule: r.schedule, assignee: r.assignee, tz: r.timezone || DEFAULT_TZ,
    };
  }

  /** Evento do encuadre (Meet) em que o prestador está ativo: o mais recente aberto com link. */
  private async encuadreEvent(workerId: string, jobPostingId: string | null): Promise<{ startsAt: Date; meetLink: string } | null> {
    if (!jobPostingId) return null;
    const { rows: [e] } = await this.pool.query<{ starts_at: Date; meet_link: string }>(
      `SELECT e.starts_at, e.meet_link
         FROM enquadre_events e JOIN enquadre_event_participants p ON p.event_id = e.id
        WHERE p.worker_id = $1 AND p.job_posting_id = $2 AND p.released_at IS NULL AND e.status = 'open' AND e.meet_link IS NOT NULL
        ORDER BY e.starts_at DESC LIMIT 1`,
      [workerId, jobPostingId],
    );
    return e ? { startsAt: e.starts_at, meetLink: e.meet_link } : null;
  }
}
