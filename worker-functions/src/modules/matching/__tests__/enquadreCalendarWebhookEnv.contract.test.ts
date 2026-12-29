/**
 * Spec 140, CA-9: without ENQUADRE_CALENDAR_WEBHOOK_URL in the PRD deploy, the watch channel is
 * never renewed and Google RSVP notices stop arriving. There is no YAML parser among the
 * dependencies, so the workflow is read line by line; commented lines never satisfy the contract.
 */
import fs from 'fs';
import path from 'path';

const read = (relative: string): string => fs.readFileSync(path.resolve(__dirname, relative), 'utf8');

const workflow = read('../../../../../.github/workflows/backend-prd.yml');
const envValue = (name: string): string | undefined =>
  new RegExp(`^\\s*${name}=(\\S+)\\s*$`, 'm').exec(workflow)?.[1];

describe('PRD deploy contract: enquadre calendar webhook', () => {
  const route = /^app\.post\('([^']+)',\s*systemContextMiddleware\('webhook:google-calendar'\)/m.exec(
    read('../../../index.ts'),
  )?.[1];

  it('finds the webhook route registered in src/index.ts (control)', () => {
    expect(route).toBeDefined();
  });

  it('sets ENQUADRE_CALENDAR_WEBHOOK_URL as https, pointing to the registered route', () => {
    const value = envValue('ENQUADRE_CALENDAR_WEBHOOK_URL');
    expect(value).toBeDefined();
    const url = new URL(value as string);
    expect(url.protocol).toBe('https:');
    expect(url.pathname).toBe(route);
  });

  it.each(['ENQUADRE_CALENDAR_ID_AR', 'ENQUADRE_GUEST_POLICY'])('sets %s', (name) => {
    expect(envValue(name)).toBeDefined();
  });
});
