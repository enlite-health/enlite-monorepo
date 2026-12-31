/** Spec 120 (CA-15): único lugar com o literal da URL pública da vaga; as demais cópias importam daqui. */
const DEFAULT_VACANCY_URL_BASE = 'https://app.enlite.health/vacantes';

/** `FRONTEND_URL` is the web app of this environment; without it the link falls back to production. */
const vacancyUrlBase = (): string => {
  const frontend = process.env.FRONTEND_URL?.trim().replace(/\/+$/, '');
  return frontend ? `${frontend}/vacantes` : DEFAULT_VACANCY_URL_BASE;
};

export const vacancyPublicUrl = (id: string): string => `${vacancyUrlBase()}/${id}`;

export const vacancyPrescreeningUrl = (id: string): string => `${vacancyPublicUrl(id)}/prescreening`;
