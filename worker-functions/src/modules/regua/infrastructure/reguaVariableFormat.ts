import { normalizeSchedule } from '../../matching/infrastructure/scheduleNormalizer';
import type { Language } from './templates/reguaCatalogTypes';

/** Funções puras que põem em palavras do prestador os fatos lidos do banco (spec 123, SUP-32). Nada aqui toca I/O. */

/** DF-15: duração do encuadre (`CreateEnquadreEventDrawer.tsx:29`) — vale para o texto "dura cerca de {duracao} minutos". */
export const ENCUADRE_DURATION_MINUTES = '60';

/** SUP-20: vaga sem `assignee` → a mensagem sai assinada pela equipe. */
export const RECRUITER_TEAM: Record<Language, string> = { 'pt-BR': 'equipe de recrutamento', 'es-AR': 'equipo de reclutamiento' };

const SERVICE_LABEL: Record<Language, Record<string, string>> = {
  'pt-BR': { AT: 'Acompanhante Terapêutico', CAREGIVER: 'Cuidador(a)', NURSE: 'Enfermeiro(a)', KINESIOLOGIST: 'Fisioterapeuta', PSYCHOLOGIST: 'Psicólogo(a)' },
  'es-AR': { AT: 'Acompañante Terapéutico', CAREGIVER: 'Cuidador/a', NURSE: 'Enfermero/a', KINESIOLOGIST: 'Kinesiólogo/a', PSYCHOLOGIST: 'Psicólogo/a' },
};
/** Código do catálogo `service_types` → rótulo. Código fora do catálogo → null (não sai o código cru para o prestador). */
export const serviceLabel = (code: string | null, language: Language): string | null => (code ? SERVICE_LABEL[language][code] ?? null : null);

/** Colunas de `worker_documents` exigidas por `getRequiredColumns` → o item como o prestador o conhece. */
const DOCUMENT_LABEL: Record<Language, Record<string, string>> = {
  'pt-BR': { identity_document_url: 'documento de identidade (DNI)', criminal_record_url: 'antecedentes criminais', resume_cv_url: 'currículo', at_certificate_url: 'certificado de AT' },
  'es-AR': { identity_document_url: 'DNI (frente)', criminal_record_url: 'certificado de antecedentes penales', resume_cv_url: 'CV', at_certificate_url: 'certificado de AT' },
};
/** Item pendente = os documentos obrigatórios que faltam, em palavras; coluna sem rótulo derruba o item (null), nunca sai o nome da coluna. */
export function pendingItemText(missing: string[], language: Language): string | null {
  const labels = missing.map((c) => DOCUMENT_LABEL[language][c]);
  return labels.length > 0 && labels.every(Boolean) ? labels.join(', ') : null;
}
/** Seção do app onde o item se resolve (todo item da régua 02 é documento). */
export const PROFILE_SECTION: Record<Language, string> = { 'pt-BR': 'Documentos', 'es-AR': 'Documentos' };

const DAY_ORDER = ['lunes', 'martes', 'miercoles', 'jueves', 'viernes', 'sabado', 'domingo'];
const DAY_SHORT: Record<Language, string[]> = {
  'pt-BR': ['Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb', 'Dom'],
  'es-AR': ['Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb', 'Dom'],
};
/**
 * `{turnos}`: dias com a mesma faixa de horas agrupados ("Seg, Qua 08:00-14:00; Sáb 09:00-13:00"), a partir do
 * horário EFETIVO da vaga (jsonb em qualquer das 2 formas). Sem nenhuma faixa válida → null.
 */
export function formatTurnos(schedule: unknown, language: Language): string | null {
  const normalized = normalizeSchedule(schedule);
  if (!normalized || typeof normalized !== 'object') return null;
  const groups = new Map<string, string[]>();
  DAY_ORDER.forEach((day, i) => {
    const slots = (normalized as Record<string, unknown>)[day];
    if (!Array.isArray(slots)) return;
    const text = slots
      .filter((s): s is { start: string; end: string } => !!s && typeof s.start === 'string' && typeof s.end === 'string')
      .map((s) => `${s.start}-${s.end}`)
      .join(language === 'pt-BR' ? ' e ' : ' y ');
    if (text) groups.set(text, [...(groups.get(text) ?? []), DAY_SHORT[language][i]]);
  });
  return groups.size > 0 ? [...groups].map(([hours, days]) => `${days.join(', ')} ${hours}`).join('; ') : null;
}

const cap = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);
/** Um horário oferecido (timestamptz) no fuso da vaga: `data` dd/MM, `hora` HH:mm, `dia` nome do dia da semana. */
export function formatSlot(at: Date, tz: string, language: Language): { data: string; hora: string; dia: string } {
  const part = (opts: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(language, { timeZone: tz, hourCycle: 'h23', ...opts }).format(at);
  return {
    data: part({ day: '2-digit', month: '2-digit' }),
    hora: part({ hour: '2-digit', minute: '2-digit' }),
    dia: cap(part({ weekday: 'long' })),
  };
}
