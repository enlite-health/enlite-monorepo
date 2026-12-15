/** Spec 120 (CA-15): único lugar com o literal da URL pública da vaga; as demais cópias importam daqui. */
export const VACANCY_URL_BASE = 'https://app.enlite.health/vacantes';

export const vacancyPublicUrl = (id: string): string => `${VACANCY_URL_BASE}/${id}`;

export const vacancyPrescreeningUrl = (id: string): string => `${vacancyPublicUrl(id)}/prescreening`;
