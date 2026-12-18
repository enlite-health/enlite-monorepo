import { DateTime } from 'luxon';
import type { Pool } from 'pg';
import type { Clock } from '@modules/regua/application/ports';
import type { EncuadreSlots } from '@modules/regua/application/replyPorts';
import type { EnquadreEventService } from '@modules/matching/application/EnquadreEventService';
import { EnquadreSlotInPastError } from '@modules/matching/application/EnquadreEventErrors';
import { HostNotInRosterError } from '@modules/matching/application/AdmissionSchedulingErrors';
import { getAdmissionCountryConfig, isAdmissionCountry, type AdmissionCountry } from '@modules/matching/domain/admissionCountries';

export type ReguaSlotsProviderDeps = {
  db: Pick<Pool, 'query'>;
  enquadre: Pick<EnquadreEventService, 'listHostFreeSlots' | 'createEvent'>;
  clock: Clock;
};

const DURATION_MINUTES = 60; // DF-15 (CreateEnquadreEventDrawer.tsx:29)
const OFFERED = 3;
const BUSINESS_DAYS = 3;
const MAX_CALENDAR_DAYS = 14; // trava do laço: feriados em sequência não deixam a busca rodar sem fim
const DAY = 'yyyy-LL-dd';
const WALL_CLOCK = "yyyy-LL-dd'T'HH:mm";

type Recruiter = { jobPostingId: string; hostId: string; hostEmail: string; assigneeUid: string; country: AdmissionCountry };

/**
 * Horários do encuadre da régua (spec 123 DF-15, SUP-20): o recrutador da vaga é o `job_postings.assignee_uid`; a agenda e a criação
 * do evento (Meet) são do `EnquadreEventService` — o mesmo caminho do botão "Crear evento" do painel, com o Calendar pelo dublê no teste.
 * Log: nada (só ids passam por aqui). Recrutador sem entrevistadora ativa do enquadre = sem agenda: lista vazia / TAKEN.
 */
export function createReguaSlotsProvider({ db, enquadre, clock }: ReguaSlotsProviderDeps): EncuadreSlots {
  async function recruiter(jobPostingId: string): Promise<Recruiter | null> {
    const { rows: [r] } = await db.query<{ country: string; assignee_uid: string | null; host_id: string | null; host_email: string | null }>(
      `SELECT jp.country, jp.assignee_uid, h.id AS host_id, h.email AS host_email
         FROM job_postings jp
         LEFT JOIN interview_hosts h ON h.user_uid = jp.assignee_uid AND h.active AND h.does_enquadre
        WHERE jp.id = $1`,
      [jobPostingId],
    );
    if (!r?.host_id || !r.host_email || !r.assignee_uid || !isAdmissionCountry(r.country)) return null;
    return { jobPostingId, hostId: r.host_id, hostEmail: r.host_email, assigneeUid: r.assignee_uid, country: r.country };
  }

  /** Eventos abertos do recrutador que tocam [from, to): a agenda do Google pode ainda não mostrá-los (e o dublê nunca mostra). */
  async function held(hostEmail: string, from: Date, to: Date): Promise<{ starts_at: Date; ends_at: Date }[]> {
    const { rows } = await db.query<{ starts_at: Date; ends_at: Date }>(
      `SELECT starts_at, ends_at FROM enquadre_events
        WHERE lower(host_email) = lower($1) AND status = 'open' AND starts_at < $3 AND ends_at > $2`,
      [hostEmail, from, to],
    );
    return rows;
  }

  const overlaps = (rows: { starts_at: Date; ends_at: Date }[], start: Date, end: Date): boolean =>
    rows.some((r) => r.starts_at < end && r.ends_at > start);

  /** `null` = o serviço não reconhece a entrevistadora no elenco do país (mesma saída de "sem agenda"). */
  async function freeTimes(r: Recruiter, date: string): Promise<string[] | null> {
    try {
      return await enquadre.listHostFreeSlots(r.jobPostingId, r.hostId, date, DURATION_MINUTES);
    } catch (err) {
      if (err instanceof HostNotInRosterError) return null;
      throw err;
    }
  }

  return {
    async freeSlots(jobPostingId) {
      const r = await recruiter(jobPostingId);
      if (!r) return [];
      const cfg = getAdmissionCountryConfig(r.country);
      const today = DateTime.fromJSDate(clock.now(), { zone: cfg.timezone }).startOf('day');
      const out: Date[] = [];
      let businessDays = 0;
      for (let i = 1; i <= MAX_CALENDAR_DAYS && businessDays < BUSINESS_DAYS && out.length < OFFERED; i += 1) {
        const day = today.plus({ days: i });
        if (day.weekday > 5 || cfg.holidays.has(day.toFormat(DAY))) continue;
        businessDays += 1;
        const times = await freeTimes(r, day.toFormat(DAY));
        if (!times) return [];
        const taken = times.length ? await held(r.hostEmail, day.toJSDate(), day.endOf('day').toJSDate()) : [];
        for (const t of times) {
          const start = DateTime.fromFormat(`${day.toFormat(DAY)} ${t}`, `${DAY} HH:mm`, { zone: cfg.timezone });
          const end = start.plus({ minutes: DURATION_MINUTES });
          // A grade é de 30 min e o horário dura 60: o candidato não pode sobrepor evento do recrutador nem um horário já oferecido.
          const clashesOffered = out.some((o) => +o < +end && +o + DURATION_MINUTES * 60_000 > +start);
          if (out.length < OFFERED && !clashesOffered && !overlaps(taken, start.toJSDate(), end.toJSDate())) out.push(start.toJSDate());
        }
      }
      return out;
    },

    async book({ jobPostingId, workerId, startsAt }) {
      const r = await recruiter(jobPostingId);
      if (!r) return 'TAKEN'; // sem agenda: a máquina cai em NO_RECRUITER_CALENDAR + VALIDATE_SHIFTS (SUP-20)
      const cfg = getAdmissionCountryConfig(r.country);
      const start = DateTime.fromJSDate(startsAt, { zone: cfg.timezone });
      const end = start.plus({ minutes: DURATION_MINUTES });
      if (overlaps(await held(r.hostEmail, start.toJSDate(), end.toJSDate()), start.toJSDate(), end.toJSDate())) return 'TAKEN';
      const times = await freeTimes(r, start.toFormat(DAY));
      if (!times?.includes(start.toFormat('HH:mm'))) return 'TAKEN';
      try {
        await enquadre.createEvent(
          jobPostingId,
          { hostId: r.hostId, startsAt: start.toFormat(WALL_CLOCK), durationMinutes: DURATION_MINUTES, workerIds: [workerId] },
          { uid: r.assigneeUid, cells: null },
          { releaseNoShow: true }, // o S4b reagenda quem faltou: a participação faltada sai na mesma transação da reserva
        );
      } catch (err) {
        if (err instanceof EnquadreSlotInPastError) return 'TAKEN';
        throw err;
      }
      return 'BOOKED';
    },
  };
}
