import { vacancyPublicUrl } from '@shared/utils/vacancyUrls';
import { FakeShortIoClient } from './FakeShortIoClient';
import { ShortIoClient } from './ShortIoClient';

export type SocialChannel = 'facebook' | 'instagram' | 'whatsapp' | 'linkedin' | 'site';

export interface BuildShortLinkInput {
  caseNumber: number;
  vacancyNumber: number;
  channel: SocialChannel;
  country?: string | null;
}

export interface BuildShortLinkResult {
  shortURL: string;
  id: string;
  originalURL: string;
}

export class ShortLinkService {
  private readonly client: Pick<ShortIoClient, 'createLink' | 'deleteLink'>;
  private readonly domain: string;

  constructor(apiKey: string, domain: string, baseUrl?: string, client?: FakeShortIoClient) {
    this.client = client ?? new ShortIoClient({ apiKey, domain, baseUrl });
    this.domain = domain;
  }

  static fromEnv(): ShortLinkService | null {
    // Same switch as `createAdmissionExternals`: the stage calls no real third party, and the app lists only vacancies with a `site` link.
    if (process.env.ADMISSION_EXTERNALS === 'fake' && process.env.ENLITE_DEPLOY_ENV === 'stage') {
      return new ShortLinkService('', '', undefined, new FakeShortIoClient());
    }
    const apiKey = process.env.SHORT_IO_API_KEY;
    const domain = process.env.SHORT_IO_DOMAIN;
    if (!apiKey || !domain) return null;
    return new ShortLinkService(apiKey, domain, process.env.SHORT_IO_BASE_URL || undefined);
  }

  async buildAndCreate(input: BuildShortLinkInput): Promise<BuildShortLinkResult> {
    const utmSource = input.channel === 'site' ? 'portal_jobs' : input.channel;
    const baseUrl = vacancyPublicUrl(`caso${input.caseNumber}-${input.vacancyNumber}`);
    const utmParams = new URLSearchParams({
      utm_source: utmSource,
      utm_medium: 'vacante',
      utm_campaign: String(input.caseNumber),
      utm_id: 'recrutamento',
      ...(input.country ? { utm_term: input.country } : {}),
    });
    const originalURL = `${baseUrl}?${utmParams.toString()}`;

    const result = await this.client.createLink({
      domain: this.domain,
      originalURL,
      title: `Caso ${input.caseNumber}-${input.vacancyNumber} — ${input.channel}`,
    });

    return { ...result, originalURL };
  }

  /** Deletes a stored short link from Short.io by its id. Idempotent. */
  async delete(id: string): Promise<void> {
    await this.client.deleteLink(id);
  }
}
