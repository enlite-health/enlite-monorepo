import { randomUUID } from 'crypto';
import type { CreateShortLinkResult, ShortIoClient } from './ShortIoClient';

/** Short.io double for the stage: no request leaves it. `.invalid` never resolves, so a stage link cannot open production. */
export class FakeShortIoClient implements Pick<ShortIoClient, 'createLink' | 'deleteLink'> {
  async createLink(): Promise<CreateShortLinkResult> {
    const id = `fake-${randomUUID()}`;
    return { shortURL: `https://short.stage.invalid/${id}`, id };
  }

  async deleteLink(): Promise<void> {}
}
