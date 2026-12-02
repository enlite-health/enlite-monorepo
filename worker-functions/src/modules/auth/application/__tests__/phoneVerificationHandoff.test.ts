import { buildHandoffUrl, buildNotMyPhoneUrl } from '../phoneVerificationHandoff';

describe('links da Luz (número lido da env, nunca literal)', () => {
  const env = { TWILIO_WHATSAPP_NUMBER: '+5491100009999' } as NodeJS.ProcessEnv;

  it('"No es mi celular": número da env, texto só com a ref opaca; sem env → undefined', () => {
    expect(buildNotMyPhoneUrl('AB23', env)).toBe(`https://wa.me/5491100009999?text=${encodeURIComponent('No es mi celular (ref. AB23)')}`);
    expect(buildNotMyPhoneUrl('AB23', {} as NodeJS.ProcessEnv)).toBeUndefined();
  });

  it('o link do CLAIM_CONFLICT segue igual (mesmo montador)', () => {
    expect(buildHandoffUrl('AB23', env)).toBe(`https://wa.me/5491100009999?text=${encodeURIComponent('Quiero unir mis datos (ref. AB23)')}`);
  });
});
