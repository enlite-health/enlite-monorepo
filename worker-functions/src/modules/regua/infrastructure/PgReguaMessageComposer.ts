import type { Pool } from 'pg';
import type { LinkAction } from '../domain/actionToken';
import type { ActionTokens } from '../application/actionPorts';
import type { Clock, ReguaInstanceRow, ReguaMessage, ReguaMessageComposer, ReguaStepRow } from '../application/ports';
import { findTemplate, languageForCountry, resolveLocalidade } from './templates/reguaTemplateCatalog';
import { vacancyPublicUrl } from '../../../shared/utils/vacancyUrls';

/** Nome do worker: token para o WhatsApp (o outbox resolve), texto para o e-mail (TokenService do outbox). */
export interface NameTokens {
  generate(workerId: string, field: string): Promise<string>;
  resolveVariables(variables: Record<string, string>): Promise<Record<string, string>>;
}

const LINK_VARS: Record<string, LinkAction> = { link_declinar: 'declinar', link_motivo: 'motivo', link_agendamento: 'agendar', link_baixa: 'baixa' };
const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const VAR = /\{([a-z_0-9]+)\}/g;

/**
 * Monta a mensagem do passo a partir do catálogo (T026-T028). Só resolve as variáveis cuja fonte está medida:
 * nome, localidade, código da vaga, links. Variável sem fonte → null (o caso de uso grava SKIPPED/NO_TEMPLATE):
 * nunca sai texto com `{variavel}` crua para o prestador.
 */
export class PgReguaMessageComposer implements ReguaMessageComposer {
  constructor(
    private readonly pool: Pool,
    private readonly names: NameTokens,
    private readonly tokens: ActionTokens | null,
    private readonly clock: Clock,
    private readonly linkBase: string,
  ) {}

  async compose(input: { step: ReguaStepRow; instance: ReguaInstanceRow; country: string | null; linkToken: string | null }): Promise<ReguaMessage | null> {
    const { step, instance } = input;
    if (step.medium === 'TIMER') return null;
    const tpl = findTemplate({ stepCode: step.stepCode, medium: step.medium, language: languageForCountry(input.country), variant: step.variant });
    if (!tpl) return null;
    const text = tpl.medium === 'WHATSAPP' ? tpl.body : `${tpl.subject}\n${tpl.html}`;
    const needed = [...new Set([...text.matchAll(VAR)].map((m) => m[1]))];
    const values = await this.resolve(needed, step, instance, tpl.medium === 'EMAIL');
    if (!values) return null;
    if (tpl.medium === 'WHATSAPP') return { medium: 'WHATSAPP', templateSlug: tpl.slug, variables: Object.fromEntries(tpl.vars.map((v) => [v, values[v]])) };
    const fill = (s: string): string => s.replace(VAR, (_, v: string) => esc(values[v]));
    return { medium: 'EMAIL', subject: tpl.subject.replace(VAR, (_, v: string) => values[v]), html: fill(tpl.html) };
  }

  private async resolve(needed: string[], step: ReguaStepRow, instance: ReguaInstanceRow, clearName: boolean): Promise<Record<string, string> | null> {
    const out: Record<string, string> = {};
    const vacancy = needed.some((v) => ['localidade', 'codigo_vaga'].includes(v)) ? await this.vacancy(instance.jobPostingId) : null;
    for (const v of needed) {
      let value: string | null = null;
      if (v === 'nome') value = await this.name(instance.workerId, clearName);
      else if (v === 'localidade') value = vacancy?.localidade ?? null;
      else if (v === 'codigo_vaga') value = vacancy?.codigo ?? null;
      else if (v === 'link_vaga') value = instance.jobPostingId ? vacancyPublicUrl(instance.jobPostingId) : null;
      else if (LINK_VARS[v] && this.tokens) value = `${this.linkBase}/regua/acao?t=${this.tokens.issue(step.id, LINK_VARS[v], this.clock.now())}`;
      if (!value) return null;
      out[v] = value;
    }
    return out;
  }

  private async name(workerId: string, clear: boolean): Promise<string | null> {
    const token = await this.names.generate(workerId, 'worker_name');
    if (!clear) return token;
    const { nome } = await this.names.resolveVariables({ nome: token });
    return nome && !nome.startsWith('tk_') ? nome : null; // sem nome legível o e-mail não sai
  }

  /** CA-11: localidade = bairro, senão cidade, nunca o endereço completo. Código = `<caso>-<vaga>` (título da vaga, mig 114). */
  private async vacancy(jobPostingId: string | null): Promise<{ localidade: string | null; codigo: string | null } | null> {
    if (!jobPostingId) return null;
    const { rows: [r] } = await this.pool.query<{ neighborhood: string | null; city: string | null; case_number: number | null; vacancy_number: number | null }>(
      `SELECT pa.neighborhood, pa.city, jp.case_number, jp.vacancy_number
         FROM job_postings jp LEFT JOIN patient_addresses pa ON pa.id = jp.patient_address_id WHERE jp.id = $1`,
      [jobPostingId],
    );
    if (!r) return null;
    const codigo = r.case_number != null && r.vacancy_number != null ? `${r.case_number}-${r.vacancy_number}` : null;
    return { localidade: resolveLocalidade(r), codigo };
  }
}
