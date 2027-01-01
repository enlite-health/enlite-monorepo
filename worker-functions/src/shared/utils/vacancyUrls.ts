/** Spec 120 (CA-15): único lugar com o literal da URL pública da vaga; as demais cópias importam daqui. */
const DEFAULT_VACANCY_URL_BASE = 'https://app.enlite.health/vacantes';

/** Web app of this environment, without a trailing slash; undefined when `FRONTEND_URL` is not set. */
export const frontendBaseUrl = (env: NodeJS.ProcessEnv = process.env): string | undefined =>
  env.FRONTEND_URL?.trim().replace(/\/+$/, '') || undefined;

/** Without `FRONTEND_URL` the link falls back to production. */
const vacancyUrlBase = (): string => {
  const frontend = frontendBaseUrl();
  return frontend ? `${frontend}/vacantes` : DEFAULT_VACANCY_URL_BASE;
};

export const vacancyPublicUrl = (id: string): string => `${vacancyUrlBase()}/${id}`;

export const vacancyPrescreeningUrl = (id: string): string => `${vacancyPublicUrl(id)}/prescreening`;
