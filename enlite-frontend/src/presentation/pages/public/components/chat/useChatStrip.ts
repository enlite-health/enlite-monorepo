import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { PublicApiService } from '@infrastructure/http/PublicApiService';
import { caseCodeOf, type ChatStrip } from './chatStrip';

const PROFESSION_KEY = 'admin.vacancyDetail.vacancyForm.professionOptions';

/** Profession (translated), zone, case code and public description of the vacancy; null when the vacancy does not load (the chat works without it). */
export function useChatStrip(jobPostingId: string | undefined, enabled: boolean): ChatStrip | null {
  const { t } = useTranslation();
  const [raw, setRaw] = useState<Omit<ChatStrip, 'profession'> & { profession: string | null } | null>(null);
  useEffect(() => {
    if (!jobPostingId || !enabled) return;
    let alive = true;
    PublicApiService.getVacancy(jobPostingId)
      .then((v) => alive && setRaw({ profession: v.required_professions?.[0] ?? null, zone: v.patient_zone ?? null, caseCode: caseCodeOf(v.case_number, v.vacancy_number), description: v.talentum_description?.trim() || null }))
      .catch(() => undefined);
    return () => { alive = false; };
  }, [jobPostingId, enabled]);
  if (!raw) return null;
  // No i18n key = no text: never a raw enum.
  const profession = raw.profession ? t(`${PROFESSION_KEY}.${raw.profession}`, { defaultValue: '' }) || null : null;
  return { ...raw, profession };
}
