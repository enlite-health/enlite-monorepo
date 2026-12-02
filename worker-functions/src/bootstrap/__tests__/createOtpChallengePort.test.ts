import { createHmac } from 'crypto';
import { createOtpChallengePort, dailyMaxFrom, phonePepperFrom, sendControlsFrom } from '../createOtpChallengePort';
import { GuardedOtpChallengePort } from '@modules/auth/application/GuardedOtpChallengePort';
import { PgOtpChallengeService } from '@modules/auth/infrastructure/PgOtpChallengeService';
import { TwilioVerifyOtpAdapter } from '@modules/auth/infrastructure/TwilioVerifyOtpAdapter';

jest.mock('twilio', () => jest.fn(() => ({})));
const mockGetInstance = jest.fn(() => ({ getPool: () => ({ query: jest.fn() }) }));
jest.mock('@shared/database/DatabaseConnection', () => ({
  DatabaseConnection: { getInstance: () => mockGetInstance() },
}));

type Interno = { inner: unknown; adapter: string; dailyMax: number };
const interno = (p: unknown) => p as Interno;

const COMPLETO = {
  TWILIO_AUTH_TEMPLATE_CONTENT_SID: 'HX-teste',
  OTP_HMAC_PEPPER: 'pepper-teste',
  TWILIO_ACCOUNT_SID: 'AC-teste',
  TWILIO_AUTH_TOKEN: 'token-teste',
};

describe('createOtpChallengePort — decorator em volta dos dois adapters', () => {
  it('sem ContentSid: GuardedOtpChallengePort com o adapter verify', () => {
    const port = createOtpChallengePort({} as NodeJS.ProcessEnv);
    expect(port).toBeInstanceOf(GuardedOtpChallengePort);
    expect(interno(port).adapter).toBe('verify');
    expect(interno(port).inner).toBeInstanceOf(TwilioVerifyOtpAdapter);
  });

  it('com o conjunto completo: GuardedOtpChallengePort com o adapter own', () => {
    const port = createOtpChallengePort({ ...COMPLETO, OTP_GLOBAL_DAILY_MAX: '99' } as NodeJS.ProcessEnv);
    expect(port).toBeInstanceOf(GuardedOtpChallengePort);
    expect(interno(port).adapter).toBe('own');
    expect(interno(port).inner).toBeInstanceOf(PgOtpChallengeService);
    expect(interno(port).dailyMax).toBe(99);
  });

  it('no ramo Verify, montar NÃO resolve o pool: sem banco configurado não lança', () => {
    mockGetInstance.mockClear();
    mockGetInstance.mockImplementation(() => { throw new Error('No database configuration found.'); });
    try {
      expect(() => createOtpChallengePort({} as NodeJS.ProcessEnv)).not.toThrow();
      expect(mockGetInstance).not.toHaveBeenCalled();
    } finally {
      mockGetInstance.mockImplementation(() => ({ getPool: () => ({ query: jest.fn() }) }));
    }
  });

  it('os dois adapters saem com o teto por país montado (env válida muda os tetos, inválida usa 10/30)', () => {
    const teto = (p: unknown) => (p as { controls: { ceiling: { countryMax: number; foreignMax: number } } }).controls.ceiling;
    expect(teto(createOtpChallengePort({} as NodeJS.ProcessEnv))).toMatchObject({ countryMax: 10, foreignMax: 30 });
    const own = createOtpChallengePort({ ...COMPLETO, OTP_COUNTRY_DAILY_MAX: '3', OTP_FOREIGN_DAILY_MAX: 'x' } as NodeJS.ProcessEnv);
    expect(teto(own)).toMatchObject({ countryMax: 3, foreignMax: 30 });
  });

  it('em Cloud Run, o teto ausente derruba a montagem', () => {
    expect(() => createOtpChallengePort({ K_SERVICE: 'worker-functions' } as NodeJS.ProcessEnv)).toThrow('OTP_GLOBAL_DAILY_MAX');
  });
});

describe('dailyMaxFrom', () => {
  it('valor válido vale em qualquer ambiente', () => {
    expect(dailyMaxFrom({ OTP_GLOBAL_DAILY_MAX: '99' } as NodeJS.ProcessEnv)).toBe(99);
    expect(dailyMaxFrom({ OTP_GLOBAL_DAILY_MAX: '99', K_SERVICE: 'x' } as NodeJS.ProcessEnv)).toBe(99);
  });

  it('sem K_SERVICE e sem env: 1000', () => {
    expect(dailyMaxFrom({} as NodeJS.ProcessEnv)).toBe(1000);
  });

  it.each([[undefined], ['0'], ['-1'], ['abc'], ['1.5'], ['']])('com K_SERVICE e valor %p: lança', (v) => {
    expect(() => dailyMaxFrom({ K_SERVICE: 'worker-functions', OTP_GLOBAL_DAILY_MAX: v } as NodeJS.ProcessEnv)).toThrow(
      'OTP_GLOBAL_DAILY_MAX must be a positive integer',
    );
  });
});

const PEPPER = 'pepper-de-teste-com-32-chars-ou-mais!';

describe('phonePepperFrom (OTP_PHONE_PEPPER)', () => {
  it('valor válido vale em qualquer ambiente', () => {
    expect(phonePepperFrom({ OTP_PHONE_PEPPER: PEPPER } as NodeJS.ProcessEnv)).toBe(PEPPER);
    expect(phonePepperFrom({ OTP_PHONE_PEPPER: PEPPER, K_SERVICE: 'x' } as NodeJS.ProcessEnv)).toBe(PEPPER);
  });

  it('sem K_SERVICE e sem env: valor fixo de dev (não segredo)', () => {
    expect(phonePepperFrom({} as NodeJS.ProcessEnv).length).toBeGreaterThanOrEqual(32);
  });

  it.each([[undefined], [''], ['curto']])('com K_SERVICE e valor %p: lança (boot cai)', (v) => {
    expect(() => phonePepperFrom({ K_SERVICE: 'worker-functions', OTP_PHONE_PEPPER: v } as NodeJS.ProcessEnv)).toThrow('OTP_PHONE_PEPPER must be set');
  });

  it('createOtpChallengePort em Cloud Run sem o pepper derruba o boot', () => {
    expect(() => createOtpChallengePort({ K_SERVICE: 'x', OTP_GLOBAL_DAILY_MAX: '99' } as NodeJS.ProcessEnv)).toThrow('OTP_PHONE_PEPPER');
  });

  it('os stores por telefone gravam HMAC(pepper, E.164); sha256 puro NÃO é a chave', async () => {
    const query = jest.fn().mockResolvedValue({ rows: [{ hits: 1, reset_at: new Date() }] });
    mockGetInstance.mockReturnValue({ getPool: () => ({ query }) });
    const TEL = '+5989155501xx'; // sintético
    const { phoneLimits } = sendControlsFrom({ OTP_PHONE_PEPPER: PEPPER } as NodeJS.ProcessEnv);
    await phoneLimits!.inWindow.increment(TEL);
    await phoneLimits!.perDay.increment(TEL);
    const hmac = createHmac('sha256', PEPPER).update(TEL).digest('hex');
    expect(query.mock.calls.map((c) => c[1][0])).toEqual([`otp-phone-win:${hmac}`, `otp-phone-day:${hmac}`]);
  });
});
