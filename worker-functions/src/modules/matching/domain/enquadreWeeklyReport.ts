import { OPERATION_TIMEZONE } from './interviewSchedule';

/**
 * Relatório semanal de enquadres (spec 112) — tipos puros e a janela da semana.
 *
 * A semana do e-mail vai de DOMINGO a SÁBADO no fuso da operação (Buenos Aires). A tela `/admin/enquadres` usa seg a dom;
 * isso é deliberado (spec 112, "Fora do escopo"). A regra de contagem é a do script `relatorio-enquadres` do ebrain.
 * Só contagens: nada aqui carrega identidade de prestador, paciente ou entrevistador.
 */

/** Totais de um dia, pelo dia do ENCUADRE (`enquadre_events.starts_at` em BA). */
export interface EnquadreDayTotals {
  /** `YYYY-MM-DD` em BA. */
  day: string;
  events: number;
  invited: number;
  selected: number;
  quickResponse: number;
  rejected: number;
  /** `outcome = 'returned'`: exibido como "Faltaram". */
  returned: number;
}

/** Uma célula do mapa dia × hora (hora de parede em BA, 0–23). */
export interface HourCell {
  day: string;
  hour: number;
  count: number;
}

/** Links curtos de publicação criados, por dia × hora × canal. */
export interface LinkCell extends HourCell {
  channel: string | null;
}

export interface EnquadreWeeklyReport {
  /** Domingo da semana, `YYYY-MM-DD`. */
  weekStart: string;
  /** Quando os dados foram lidos, já formatado em BA (`DD/MM/YYYY HH:MM`). */
  generatedAt: string;
  days: EnquadreDayTotals[];
  invitations: HourCell[];
  links: LinkCell[];
  /** Vacantes distintas com link criado na semana. */
  linkPostings: number;
}

export interface EnquadreReportTotals {
  events: number;
  invited: number;
  invitations: number;
  links: number;
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Data de calendário em Buenos Aires do instante dado (`YYYY-MM-DD`). */
export function buenosAiresDate(instant: Date): string {
  // en-CA formata como YYYY-MM-DD.
  return new Intl.DateTimeFormat('en-CA', { timeZone: OPERATION_TIMEZONE, year: 'numeric', month: '2-digit', day: '2-digit' }).format(instant);
}

/** Os 7 dias (domingo a sábado) da semana que contém `referenceDate` (`YYYY-MM-DD`, data de calendário em BA). */
export function weekWindow(referenceDate: string): { start: string; end: string; days: string[] } {
  if (!ISO_DATE.test(referenceDate) || Number.isNaN(Date.parse(`${referenceDate}T00:00:00Z`))) {
    throw new Error('referenceDate deve ser YYYY-MM-DD');
  }
  // Aritmética de calendário em UTC puro: a data já é a de BA, então não há fuso a aplicar aqui.
  const ref = new Date(`${referenceDate}T00:00:00Z`);
  const sunday = ref.getTime() - ref.getUTCDay() * 86_400_000;
  const days = Array.from({ length: 7 }, (_, i) => new Date(sunday + i * 86_400_000).toISOString().slice(0, 10));
  return { start: days[0], end: days[6], days };
}

export function reportTotals(r: EnquadreWeeklyReport): EnquadreReportTotals {
  const sum = <T>(xs: T[], f: (x: T) => number): number => xs.reduce((acc, x) => acc + f(x), 0);
  return {
    events: sum(r.days, (d) => d.events),
    invited: sum(r.days, (d) => d.invited),
    invitations: sum(r.invitations, (c) => c.count),
    links: sum(r.links, (c) => c.count),
  };
}

/** `dd/mm` de um `YYYY-MM-DD`. */
export function ddmm(isoDate: string): string {
  return `${isoDate.slice(8, 10)}/${isoDate.slice(5, 7)}`;
}

export function reportSubject(r: EnquadreWeeklyReport): string {
  const w = weekWindow(r.weekStart);
  return `Enquadres — semana ${ddmm(w.start)} a ${ddmm(w.end)} · ${reportTotals(r).invited} convocados`;
}
