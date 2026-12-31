import { TwilioVerifyOtpAdapter } from '@modules/auth/infrastructure/TwilioVerifyOtpAdapter';
jest.mock('@shared/logging', () => ({
  logger:      { child: jest.fn().mockReturnValue({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }) },
  reportError: jest.fn(),
  loggingAls:  { run: jest.fn() },
}));

import { InitWorkerUseCase } from '../InitWorkerUseCase';
import { Result } from '@shared/utils/Result';
import { Worker } from '../../domain/Worker';
import { logger, reportError } from '@shared/logging';
import { resourceIdHash } from '@shared/audit/resourceAccessLog';
import { maskPhoneForLog } from '@shared/utils/phoneMask';

// ─── Dados de teste realistas ────────────────────────────────────────────────

const REAL_AUTH_UID = 'abc123XYZ789def';
const REAL_EMAIL = 'joana.silva@gmail.com';
const REAL_PHONE = '+5511998887766';
const WORKER_ID = 'f47ac10b-58cc-4372-a567-0e02b2c3d479';

const IMPORTED_AUTH_UID_ANACARE = 'anacareimport_+5411999887766';
const IMPORTED_AUTH_UID_CANDIDATO = 'candidatoimport_+5411999887766';
const IMPORTED_AUTH_UID_PRETALN = 'pretalnimport_+5411999887766';
const IMPORTED_AUTH_UID_BASE1 = 'base1import_5491528261243';
const IMPORTED_AUTH_UID_CLICKUP_ENCUADRE = 'clickup_encuadre_86abvef8g';

const mockWorker: Worker = {
  id: WORKER_ID,
  authUid: REAL_AUTH_UID,
  email: REAL_EMAIL,
  phone: REAL_PHONE,
  currentStep: 1,
  status: 'INCOMPLETE_REGISTER',
  country: 'BR',
  timezone: 'America/Sao_Paulo',
  registrationCompleted: false,
  createdAt: new Date('2024-06-01T10:00:00Z'),
  updatedAt: new Date('2024-06-01T10:00:00Z'),
};

// ─── Factories de mock ────────────────────────────────────────────────────────

const makeRepository = (overrides = {}) => ({
  hasAbsorbedRealLogin: jest.fn().mockResolvedValue(Result.ok(false)),
  findByAuthUid: jest.fn().mockResolvedValue(Result.ok(null)),
  findByEmail: jest.fn().mockResolvedValue(Result.ok(null)),
  findByPhoneCandidates: jest.fn().mockResolvedValue(Result.ok(null)),
  create: jest.fn().mockResolvedValue(Result.ok(mockWorker)),
  updateAuthUid: jest.fn().mockResolvedValue(Result.ok(mockWorker)),
  updateImportedWorkerData: jest.fn().mockResolvedValue(Result.ok(mockWorker)),
  findById: jest.fn(),
  findByPhone: jest.fn(),
  updatePersonalInfo: jest.fn(),
  updateStep: jest.fn(),
  delete: jest.fn(),
  deleteByAuthUid: jest.fn(),
  ...overrides,
});

const makeTwilioVerify = (overrides = {}) => ({
  startVerification: jest.fn().mockResolvedValue({ verificationSid: 'VE_TEST_SID' }),
  checkVerification: jest.fn().mockResolvedValue({ valid: true, status: 'approved' }),
  ...overrides,
});

// Padrão = token com e-mail verificado (Google, ou e-mail/senha depois do link): o caminho legítimo.
const makeCreateDTO = (overrides = {}) => ({
  authUid: REAL_AUTH_UID,
  email: REAL_EMAIL,
  emailVerified: true,
  phone: REAL_PHONE,
  country: 'BR',
  ...overrides,
});

// ─── Testes ───────────────────────────────────────────────────────────────────

describe('InitWorkerUseCase', () => {

  describe('Cenário 1 — Worker novo (nenhum registro existe)', () => {
    it('deve criar worker e retornar status ok com o worker criado', async () => {
      const repo = makeRepository();
      const useCase = new InitWorkerUseCase(repo as any);

      const result = await useCase.execute(makeCreateDTO());

      expect(result.isSuccess).toBe(true);
      const output = result.getValue();
      expect(output.status).toBe('ok');
      if (output.status === 'ok') {
        expect(output.worker).toEqual(mockWorker);
      }
    });

    it('deve chamar create com os dados corretos incluindo lgpdOptIn e whatsappPhone', async () => {
      const repo = makeRepository();
      const useCase = new InitWorkerUseCase(repo as any);
      const dto = makeCreateDTO({ lgpdOptIn: true, whatsappPhone: '+5491123456789' });

      await useCase.execute(dto);

      expect(repo.create).toHaveBeenCalledWith({
        authUid: dto.authUid,
        email: dto.email,
        phone: dto.phone,
        whatsappPhone: '+5491123456789',
        lgpdOptIn: true,
        country: dto.country,
        isTest: false,
      });
    });

    it('deve chamar create com lgpdOptIn e whatsappPhone undefined quando não fornecidos', async () => {
      const repo = makeRepository();
      const useCase = new InitWorkerUseCase(repo as any);
      const dto = makeCreateDTO();

      await useCase.execute(dto);

      expect(repo.create).toHaveBeenCalledWith(
        expect.objectContaining({
          authUid: dto.authUid,
          email: dto.email,
          phone: dto.phone,
          lgpdOptIn: undefined,
          whatsappPhone: undefined,
          country: dto.country,
        })
      );
    });

    it('deve persistir lgpdOptIn=false quando enviado explicitamente como false', async () => {
      const repo = makeRepository();
      const useCase = new InitWorkerUseCase(repo as any);

      await useCase.execute(makeCreateDTO({ lgpdOptIn: false }));

      expect(repo.create).toHaveBeenCalledWith(
        expect.objectContaining({ lgpdOptIn: false })
      );
    });
  });

  describe('Cenário 2 — AuthUid já existe (idempotência)', () => {
    it('deve retornar status ok com worker existente sem chamar create', async () => {
      const existingWorker = { ...mockWorker };
      const repo = makeRepository({
        findByAuthUid: jest.fn().mockResolvedValue(Result.ok(existingWorker)),
      });
      const useCase = new InitWorkerUseCase(repo as any);

      const result = await useCase.execute(makeCreateDTO());

      expect(result.isSuccess).toBe(true);
      const output = result.getValue();
      expect(output.status).toBe('ok');
      if (output.status === 'ok') {
        expect(output.worker).toBe(existingWorker);
      }
      expect(repo.create).not.toHaveBeenCalled();
      expect(repo.findByEmail).not.toHaveBeenCalled();
    });
  });

  describe('Cenário 3 — Email existe com authUid diferente (reconexão Google Identity)', () => {
    const workerWithOldAuthUid: Worker = {
      ...mockWorker,
      authUid: 'oldAuthUidFromPreviousAccount',
      id: 'e3d4f5a6-7890-4b12-8c34-56d78e90f123',
    };

    it('deve chamar updateAuthUid com o id do worker existente e o novo authUid', async () => {
      const repo = makeRepository({
        findByAuthUid: jest.fn().mockResolvedValue(Result.ok(null)),
        findByEmail: jest.fn().mockResolvedValue(Result.ok(workerWithOldAuthUid)),
        updateAuthUid: jest.fn().mockResolvedValue(
          Result.ok({ ...workerWithOldAuthUid, authUid: REAL_AUTH_UID })
        ),
      });
      const useCase = new InitWorkerUseCase(repo as any);

      const result = await useCase.execute(makeCreateDTO());

      expect(result.isSuccess).toBe(true);
      expect(repo.updateAuthUid).toHaveBeenCalledWith(
        workerWithOldAuthUid.id,
        REAL_AUTH_UID,
        undefined,
        undefined,
      );
      expect(repo.create).not.toHaveBeenCalled();
    });

    it('deve retornar status ok com worker com authUid atualizado', async () => {
      const updatedWorker = { ...workerWithOldAuthUid, authUid: REAL_AUTH_UID };
      const repo = makeRepository({
        findByAuthUid: jest.fn().mockResolvedValue(Result.ok(null)),
        findByEmail: jest.fn().mockResolvedValue(Result.ok(workerWithOldAuthUid)),
        updateAuthUid: jest.fn().mockResolvedValue(Result.ok(updatedWorker)),
      });
      const useCase = new InitWorkerUseCase(repo as any);

      const result = await useCase.execute(makeCreateDTO());

      const output = result.getValue();
      expect(output.status).toBe('ok');
      if (output.status === 'ok') {
        expect(output.worker.authUid).toBe(REAL_AUTH_UID);
      }
    });

    it('deve passar consentAt quando lgpdOptIn=true na reconexão por email', async () => {
      const repo = makeRepository({
        findByAuthUid: jest.fn().mockResolvedValue(Result.ok(null)),
        findByEmail: jest.fn().mockResolvedValue(Result.ok(workerWithOldAuthUid)),
        updateAuthUid: jest.fn().mockResolvedValue(Result.ok(mockWorker)),
      });
      const useCase = new InitWorkerUseCase(repo as any);

      await useCase.execute(makeCreateDTO({ lgpdOptIn: true }));

      const call = repo.updateAuthUid.mock.calls[0];
      expect(call[3]).toBeInstanceOf(Date);
    });

    it('NÃO deve passar consentAt quando lgpdOptIn=false na reconexão por email', async () => {
      const repo = makeRepository({
        findByAuthUid: jest.fn().mockResolvedValue(Result.ok(null)),
        findByEmail: jest.fn().mockResolvedValue(Result.ok(workerWithOldAuthUid)),
        updateAuthUid: jest.fn().mockResolvedValue(Result.ok(mockWorker)),
      });
      const useCase = new InitWorkerUseCase(repo as any);

      await useCase.execute(makeCreateDTO({ lgpdOptIn: false }));

      const call = repo.updateAuthUid.mock.calls[0];
      expect(call[3]).toBeUndefined();
    });
  });

  describe('Cenário 3b — DP-20: ficha achada por e-mail + token com e-mail NÃO verificado', () => {
    // Ataque: alguém cria conta e-mail/senha no Firebase com o e-mail da ficha de outra pessoa
    // (o Firebase emite token sem verificação) e chama o init. Não pode religar sem prova de posse.
    const PHONE_DA_FICHA = '5491155261243';
    const fichaImportadaComTelefone: Worker = {
      ...mockWorker, id: 'a1b2c3d4-0000-4000-8000-0000000000cc', authUid: 'anacareimport_+5491155261243', phone: PHONE_DA_FICHA,
    };
    const fichaImportadaSemTelefone: Worker = { ...fichaImportadaComTelefone, id: 'a1b2c3d4-0000-4000-8000-0000000000dd', phone: undefined };
    const fichaComLoginReal: Worker = { ...mockWorker, id: 'a1b2c3d4-0000-4000-8000-0000000000aa', authUid: 'uidDaVitimaNoFirebase' };
    const fichaTalentum: Worker = { ...mockWorker, id: 'a1b2c3d4-0000-4000-8000-0000000000bb', authUid: 'talentum_9f8e7d' };
    const atacante = { authUid: 'uidDoAtacante', emailVerified: false, phone: '+5491177778888' };

    it('ficha reclamável COM telefone → claim_pending: OTP ao telefone DA FICHA, sem religar nem criar', async () => {
      const repo = makeRepository({ findByEmail: jest.fn().mockResolvedValue(Result.ok(fichaImportadaComTelefone)) });
      const twilio = makeTwilioVerify();
      const result = await new InitWorkerUseCase(repo as any, new TwilioVerifyOtpAdapter(twilio as any)).execute(makeCreateDTO(atacante));

      expect(result.isSuccess).toBe(true);
      expect(result.getValue()).toEqual({
        status: 'claim_pending',
        candidateWorkerId: fichaImportadaComTelefone.id,
        phoneMasked: expect.any(String),
        verificationSid: 'VE_TEST_SID',
      });
      // o código vai ao número da ficha, NUNCA ao do payload (o atacante mandou o dele)
      expect(twilio.startVerification).toHaveBeenCalledWith(`+${PHONE_DA_FICHA}`, expect.objectContaining({ fichaIsTest: false }));
      expect(repo.updateAuthUid).not.toHaveBeenCalled();
      expect(repo.updateImportedWorkerData).not.toHaveBeenCalled();
      expect(repo.create).not.toHaveBeenCalled();
    });

    it.each([
      ['ficha reclamável SEM telefone', fichaImportadaSemTelefone],
      ['ficha com login real (não reclamável)', fichaComLoginReal],
      ['ficha talentum_ (sintética não reclamável)', fichaTalentum],
    ])('%s → EMAIL_NOT_VERIFIED, sem OTP, sem religar e sem criar', async (_c, ficha) => {
      const repo = makeRepository({ findByEmail: jest.fn().mockResolvedValue(Result.ok(ficha)) });
      const twilio = makeTwilioVerify();
      const result = await new InitWorkerUseCase(repo as any, new TwilioVerifyOtpAdapter(twilio as any)).execute(makeCreateDTO(atacante));

      expect(result.isFailure).toBe(true);
      expect(result.error).toBe('EMAIL_NOT_VERIFIED');
      expect(twilio.startVerification).not.toHaveBeenCalled();
      expect(repo.updateAuthUid).not.toHaveBeenCalled();
      expect(repo.create).not.toHaveBeenCalled();
    });

    it('sobrevivente sintética que absorveu login real → EMAIL_NOT_VERIFIED (o confirm recusaria)', async () => {
      const repo = makeRepository({
        findByEmail: jest.fn().mockResolvedValue(Result.ok(fichaImportadaComTelefone)),
        hasAbsorbedRealLogin: jest.fn().mockResolvedValue(Result.ok(true)),
      });
      const twilio = makeTwilioVerify();
      const result = await new InitWorkerUseCase(repo as any, new TwilioVerifyOtpAdapter(twilio as any)).execute(makeCreateDTO(atacante));

      expect(result.error).toBe('EMAIL_NOT_VERIFIED');
      expect(twilio.startVerification).not.toHaveBeenCalled();
    });

    it('blocked → books the 24 h check with the current login hashed; if booking fails, the answer is the same and the failure is reported', async () => {
      const ficha = { ...fichaImportadaComTelefone, phone: undefined };
      const run = (schedule: jest.Mock) =>
        new InitWorkerUseCase(makeRepository({ findByEmail: jest.fn().mockResolvedValue(Result.ok(ficha)) }) as any, undefined, { schedule }).execute(makeCreateDTO(atacante));

      const schedule = jest.fn().mockResolvedValue(undefined);
      expect((await run(schedule)).error).toBe('EMAIL_NOT_VERIFIED');
      expect(schedule.mock.calls).toEqual([[{ workerId: ficha.id, loginHash: resourceIdHash(ficha.authUid) }]]);
      expect(reportError).not.toHaveBeenCalled();

      expect((await run(jest.fn().mockRejectedValue(new Error('queue down')))).error).toBe('EMAIL_NOT_VERIFIED');
      expect(reportError).toHaveBeenCalledTimes(1);
    });

    it('Twilio falha no OTP → TWILIO_ERROR, sem religar', async () => {
      const repo = makeRepository({ findByEmail: jest.fn().mockResolvedValue(Result.ok(fichaImportadaComTelefone)) });
      const twilio = makeTwilioVerify({ startVerification: jest.fn().mockRejectedValue(new Error('63111')) });
      const result = await new InitWorkerUseCase(repo as any, new TwilioVerifyOtpAdapter(twilio as any)).execute(makeCreateDTO(atacante));

      expect(result.error).toBe('TWILIO_ERROR:63111');
      expect(repo.updateAuthUid).not.toHaveBeenCalled();
    });

    it('mesma ficha, token COM email_verified=true → religa (caminho legítimo) e loga worker_relinked_by_email sem PII', async () => {
      const repo = makeRepository({
        findByEmail: jest.fn().mockResolvedValue(Result.ok(fichaImportadaComTelefone)),
        updateAuthUid: jest.fn().mockResolvedValue(Result.ok({ ...fichaImportadaComTelefone, authUid: 'uidNovoDaDona' })),
      });
      const twilio = makeTwilioVerify();
      const result = await new InitWorkerUseCase(repo as any, new TwilioVerifyOtpAdapter(twilio as any)).execute(makeCreateDTO({ authUid: 'uidNovoDaDona', emailVerified: true }));

      expect(result.isSuccess).toBe(true);
      expect(repo.updateAuthUid).toHaveBeenCalledWith(fichaImportadaComTelefone.id, 'uidNovoDaDona', undefined, undefined);
      expect(twilio.startVerification).not.toHaveBeenCalled();

      // o mock do logger é compartilhado entre testes: vale a ÚLTIMA chamada (a deste teste)
      const childResults = (logger.child as jest.Mock).mock.results.map((r) => r.value.info as jest.Mock);
      const relinkLog = childResults.flatMap((info) => info.mock.calls.map((c) => c[0])).filter((p) => p?.msg === 'worker_relinked_by_email').pop();
      expect(relinkLog).toEqual({ msg: 'worker_relinked_by_email', workerIdHash: expect.stringMatching(/^[0-9a-f]{12}$/), emailVerified: true, fromImported: true });
      expect(JSON.stringify(relinkLog)).not.toContain(fichaImportadaComTelefone.id);
      expect(JSON.stringify(relinkLog)).not.toContain(REAL_EMAIL);
    });

    it('e-mail sem ficha + token não verificado → cadastro novo segue (o gate é só para religar)', async () => {
      const repo = makeRepository();
      const result = await new InitWorkerUseCase(repo as any).execute(makeCreateDTO({ emailVerified: false }));

      expect(result.isSuccess).toBe(true);
      expect(repo.create).toHaveBeenCalledTimes(1);
    });

    it('ficha do PRÓPRIO uid achada por e-mail + token não verificado → ok, nada muda', async () => {
      const repo = makeRepository({ findByEmail: jest.fn().mockResolvedValue(Result.ok(mockWorker)) });
      const result = await new InitWorkerUseCase(repo as any).execute(makeCreateDTO({ emailVerified: false }));

      expect(result.isSuccess).toBe(true);
      expect(repo.updateAuthUid).not.toHaveBeenCalled();
    });
  });

  describe('Cenário 3c — SMS só quando a pessoa pede, nunca no login do app (decisão 02/12)', () => {
    const PHONE_DA_FICHA = '5491155254242';
    const ficha: Worker = {
      ...mockWorker, id: 'a1b2c3d4-0000-4000-8000-0000000000ee', authUid: 'anacareimport_+5491155254242', phone: PHONE_DA_FICHA,
    };
    const naoVerificado = { authUid: 'uidDoLoginDoApp', emailVerified: false, phone: undefined };
    const run = (extra: Record<string, unknown>, fichaAchada: Worker = ficha) => {
      const repo = makeRepository({ findByEmail: jest.fn().mockResolvedValue(Result.ok(fichaAchada)) });
      const twilio = makeTwilioVerify();
      const exec = new InitWorkerUseCase(repo as any, new TwilioVerifyOtpAdapter(twilio as any)).execute(makeCreateDTO({ ...naoVerificado, ...extra }));
      return { repo, twilio, exec };
    };

    it.each([
      ['lgpdOptIn ausente', { appLogin: true }],
      ['lgpdOptIn false', { appLogin: true, lgpdOptIn: false }],
    ])('login do app (%s): claim_available só com a dica; ZERO OTP; não religa; não cria (DP-20 intacta)', async (_c, extra) => {
      const { repo, twilio, exec } = run(extra);
      const result = await exec;

      expect(result.getValue()).toEqual({ status: 'claim_available', code: 'CLAIM_AVAILABLE', phoneHint: { countryCode: '+54', last4: '4242' }, consentRequired: true });
      expect(JSON.stringify(result.getValue())).not.toContain(PHONE_DA_FICHA);
      expect(twilio.startVerification).not.toHaveBeenCalled();
      expect(repo.updateAuthUid).not.toHaveBeenCalled();
      expect(repo.updateImportedWorkerData).not.toHaveBeenCalled();
      expect(repo.create).not.toHaveBeenCalled();
    });

    it('aceite: consentRequired é false só quando a ficha já tem lgpd_consent_at; true quando não tem', async () => {
      const com = await run({ appLogin: true }, { ...ficha, lgpdConsentAt: new Date('2026-11-01T10:00:00Z') }).exec;
      const sem = await run({ appLogin: true }, ficha).exec;
      expect(com.getValue()).toMatchObject({ status: 'claim_available', consentRequired: false });
      expect(sem.getValue()).toMatchObject({ status: 'claim_available', consentRequired: true });
    });

    describe('"No es mi celular" → WhatsApp da Luz (handoffUrl montado no servidor)', () => {
      const envAntes = process.env.TWILIO_WHATSAPP_NUMBER;
      afterEach(() => {
        if (envAntes === undefined) delete process.env.TWILIO_WHATSAPP_NUMBER; else process.env.TWILIO_WHATSAPP_NUMBER = envAntes;
      });

      it('com a env do número: link wa.me para a Luz, texto só com a ref opaca (sem telefone nem e-mail)', async () => {
        process.env.TWILIO_WHATSAPP_NUMBER = '+5491100009999';
        const value = (await run({ appLogin: true }).exec).getValue() as { handoffUrl?: string };
        expect(value.handoffUrl).toMatch(/^https:\/\/wa\.me\/5491100009999\?text=/);
        const text = decodeURIComponent(value.handoffUrl!.split('?text=')[1]);
        expect(text).toMatch(/^No es mi celular \(ref\. [A-Z2-9]{4,}\)$/);
        expect(value.handoffUrl).not.toContain(PHONE_DA_FICHA);
        expect(value.handoffUrl).not.toContain(REAL_EMAIL);
      });

      it('sem a env: sem handoffUrl (nada inventado, nada hardcoded)', async () => {
        delete process.env.TWILIO_WHATSAPP_NUMBER;
        const value = (await run({ appLogin: true }).exec).getValue();
        expect(value).not.toHaveProperty('handoffUrl');
      });
    });

    it.each([
      ['ficha sem telefone', { ...ficha, phone: undefined }],
      ['ficha com login real', { ...ficha, authUid: 'uidDaVitimaNoFirebase' }],
      ['ficha talentum_', { ...ficha, authUid: 'talentum_9f8e7d' }],
    ])('login do app, %s: continua EMAIL_NOT_VERIFIED (nada é oferecido)', async (_c, f) => {
      const { twilio, exec } = run({ appLogin: true }, f as Worker);
      const result = await exec;
      expect(result.error).toBe('EMAIL_NOT_VERIFIED');
      expect(twilio.startVerification).not.toHaveBeenCalled();
    });

    it('cadastro do app (appLogin true + lgpdOptIn true): segue como sempre — claim_pending com OTP ao telefone DA FICHA', async () => {
      const { repo, twilio, exec } = run({ appLogin: true, lgpdOptIn: true });
      const result = await exec;

      expect(result.getValue()).toEqual({
        status: 'claim_pending', candidateWorkerId: ficha.id, phoneMasked: expect.any(String), verificationSid: 'VE_TEST_SID',
      });
      expect(twilio.startVerification).toHaveBeenCalledTimes(1);
      expect(twilio.startVerification).toHaveBeenCalledWith(`+${PHONE_DA_FICHA}`, expect.anything());
      expect(repo.updateAuthUid).not.toHaveBeenCalled();
    });

    it.each([
      ['appLogin ausente', {}],
      ['appLogin false', { appLogin: false }],
      ['appLogin ausente + lgpdOptIn true', { lgpdOptIn: true }],
    ])('canal web (%s): segue como sempre — claim_pending com OTP', async (_c, extra) => {
      const { twilio, exec } = run(extra);
      const result = await exec;

      expect(result.getValue()).toMatchObject({ status: 'claim_pending', candidateWorkerId: ficha.id });
      expect(twilio.startVerification).toHaveBeenCalledTimes(1);
    });
  });

  describe('Cenário 4 — Email existe com mesmo authUid', () => {
    it('deve retornar status ok sem chamar updateAuthUid nem create', async () => {
      const existingWorker: Worker = { ...mockWorker };
      const repo = makeRepository({
        findByAuthUid: jest.fn().mockResolvedValue(Result.ok(null)),
        findByEmail: jest.fn().mockResolvedValue(Result.ok(existingWorker)),
      });
      const useCase = new InitWorkerUseCase(repo as any);

      const result = await useCase.execute(makeCreateDTO());

      expect(result.isSuccess).toBe(true);
      const output = result.getValue();
      expect(output.status).toBe('ok');
      if (output.status === 'ok') {
        expect(output.worker).toBe(existingWorker);
      }
      expect(repo.updateAuthUid).not.toHaveBeenCalled();
      expect(repo.create).not.toHaveBeenCalled();
    });
  });

  describe('Cenário 5 — Worker importado por telefone → claim_pending (OTP)', () => {
    const importedWorkerAnacare: Worker = {
      ...mockWorker,
      authUid: IMPORTED_AUTH_UID_ANACARE,
      email: 'importado@anacareimport.invalid',
      id: 'a1b2c3d4-1234-4abc-8def-9876543210ab',
    };

    const importedWorkerCandidato: Worker = {
      ...mockWorker,
      authUid: IMPORTED_AUTH_UID_CANDIDATO,
      email: 'importado@candidatoimport.invalid',
      id: 'b2c3d4e5-2345-4bcd-9ef0-0987654321bc',
    };

    const importedWorkerPretaln: Worker = {
      ...mockWorker,
      authUid: IMPORTED_AUTH_UID_PRETALN,
      email: 'importado@pretalnimport.invalid',
      id: 'c3d4e5f6-3456-4cde-a012-1098765432cd',
    };

    const importedWorkerBase1: Worker = {
      ...mockWorker,
      authUid: IMPORTED_AUTH_UID_BASE1,
      email: 'base1import_5491528261243@enlite.import',
      id: 'd4e5f6a7-4567-4def-b123-4321098765de',
    };

    const importedWorkerClickup: Worker = {
      ...mockWorker,
      authUid: IMPORTED_AUTH_UID_CLICKUP_ENCUADRE,
      email: 'clickup_encuadre_86abvef8g@enlite.import',
      id: 'e5f6a7b8-5678-4efg-c234-5432109876ef',
    };

    it.each([
      ['anacareimport_', importedWorkerAnacare],
      ['candidatoimport_', importedWorkerCandidato],
      ['pretalnimport_', importedWorkerPretaln],
      ['base1import_', importedWorkerBase1],
      ['clickup_encuadre_', importedWorkerClickup],
    ])(
      'deve retornar claim_pending quando authUid começa com %s',
      async (_, importedWorker) => {
        const twilio = makeTwilioVerify();
        const repo = makeRepository({
          findByAuthUid: jest.fn().mockResolvedValue(Result.ok(null)),
          findByEmail: jest.fn().mockResolvedValue(Result.ok(null)),
          findByPhoneCandidates: jest.fn().mockResolvedValue(Result.ok(importedWorker)),
        });
        const useCase = new InitWorkerUseCase(repo as any, new TwilioVerifyOtpAdapter(twilio as any));

        const result = await useCase.execute(makeCreateDTO());

        expect(result.isSuccess).toBe(true);
        const output = result.getValue();
        expect(output.status).toBe('claim_pending');
        if (output.status === 'claim_pending') {
          expect(output.candidateWorkerId).toBe(importedWorker.id);
          expect(output.verificationSid).toBe('VE_TEST_SID');
          expect(output.phoneMasked).toBeTruthy();
        }
        // NÃO deve mutar o banco
        expect(repo.updateImportedWorkerData).not.toHaveBeenCalled();
        expect(repo.create).not.toHaveBeenCalled();
      }
    );

    it('deve chamar startVerification com o phone DA FICHA (anti-hijack)', async () => {
      const FICHA_PHONE = '+5491155261243';
      const importedWorker: Worker = {
        ...importedWorkerAnacare,
        phone: FICHA_PHONE,
      };
      const twilio = makeTwilioVerify();
      const repo = makeRepository({
        findByAuthUid: jest.fn().mockResolvedValue(Result.ok(null)),
        findByEmail: jest.fn().mockResolvedValue(Result.ok(null)),
        findByPhoneCandidates: jest.fn().mockResolvedValue(Result.ok(importedWorker)),
      });
      const useCase = new InitWorkerUseCase(repo as any, new TwilioVerifyOtpAdapter(twilio as any));

      // Payload envia phone DIFERENTE da ficha
      await useCase.execute(makeCreateDTO({ phone: '+5491199887766' }));

      expect(twilio.startVerification).toHaveBeenCalledWith(FICHA_PHONE, expect.objectContaining({ fichaIsTest: false }));
    });

    it('deve retornar fail quando Twilio Verify lança erro', async () => {
      const twilio = makeTwilioVerify({
        startVerification: jest.fn().mockRejectedValue(new Error('Twilio unavailable')),
      });
      const repo = makeRepository({
        findByAuthUid: jest.fn().mockResolvedValue(Result.ok(null)),
        findByEmail: jest.fn().mockResolvedValue(Result.ok(null)),
        findByPhoneCandidates: jest.fn().mockResolvedValue(Result.ok(importedWorkerAnacare)),
      });
      const useCase = new InitWorkerUseCase(repo as any, new TwilioVerifyOtpAdapter(twilio as any));

      const result = await useCase.execute(makeCreateDTO());

      expect(result.isFailure).toBe(true);
      expect(result.error).toContain('TWILIO_ERROR');
    });

    it('sem twilioVerify injetado deve retornar claim_pending com sid sintético', async () => {
      const repo = makeRepository({
        findByAuthUid: jest.fn().mockResolvedValue(Result.ok(null)),
        findByEmail: jest.fn().mockResolvedValue(Result.ok(null)),
        findByPhoneCandidates: jest.fn().mockResolvedValue(Result.ok(importedWorkerAnacare)),
      });
      // Sem twilioVerify (undefined) — fallback para TWILIO_NOT_CONFIGURED
      const useCase = new InitWorkerUseCase(repo as any);

      const result = await useCase.execute(makeCreateDTO());

      expect(result.isSuccess).toBe(true);
      const output = result.getValue();
      expect(output.status).toBe('claim_pending');
      if (output.status === 'claim_pending') {
        expect(output.verificationSid).toBe('TWILIO_NOT_CONFIGURED');
      }
    });

    // Achado do gate 12/09: worker_claim_otp_triggered logava phoneE164 CRU.
    // Padrão dos outros 4 sítios corrigidos nesta branch: planta telefone
    // sentinela distinto de qualquer outro usado no arquivo, prova ausência
    // do valor cru (inteiro e por dígitos finais) e presença do mascarado.
    it('mascara phoneE164 no log worker_claim_otp_triggered, nunca o valor cru', async () => {
      const SENTINEL_PHONE = '+5491199990000';
      const importedWorkerSentinel: Worker = {
        ...importedWorkerAnacare,
        phone: SENTINEL_PHONE,
      };
      const twilio = makeTwilioVerify();
      const repo = makeRepository({
        findByAuthUid: jest.fn().mockResolvedValue(Result.ok(null)),
        findByEmail: jest.fn().mockResolvedValue(Result.ok(null)),
        findByPhoneCandidates: jest.fn().mockResolvedValue(Result.ok(importedWorkerSentinel)),
      });
      const useCase = new InitWorkerUseCase(repo as any, new TwilioVerifyOtpAdapter(twilio as any));

      await useCase.execute(makeCreateDTO());

      const mockChildLogger = (logger.child as jest.Mock)();
      const infoArgs = JSON.stringify((mockChildLogger.info as jest.Mock).mock.calls);
      expect(infoArgs).not.toContain(SENTINEL_PHONE);
      expect(infoArgs).not.toContain('1199990000');
      expect(infoArgs).toContain(maskPhoneForLog(SENTINEL_PHONE));
      // candidateWorkerId e fromAuthUid identificam o REGISTRO (não são PII de
      // terceiro) — permanecem crus, prova que não sumiram do log por engano.
      expect(infoArgs).toContain(importedWorkerSentinel.id);
      expect(infoArgs).toContain(IMPORTED_AUTH_UID_ANACARE);
    });
  });

  describe('Cenário 6 — Worker por telefone mas NÃO importado (authUid real)', () => {
    it('não deve migrar — deve criar novo worker ignorando o existente por telefone', async () => {
      const realWorkerByPhone: Worker = {
        ...mockWorker,
        authUid: 'xyzAnotherRealUid999',
        email: 'outro.usuario@gmail.com',
        id: 'd4e5f6a7-4567-4def-b123-2109876543de',
      };
      const repo = makeRepository({
        findByAuthUid: jest.fn().mockResolvedValue(Result.ok(null)),
        findByEmail: jest.fn().mockResolvedValue(Result.ok(null)),
        findByPhoneCandidates: jest.fn().mockResolvedValue(Result.ok(realWorkerByPhone)),
      });
      const useCase = new InitWorkerUseCase(repo as any);

      await useCase.execute(makeCreateDTO());

      expect(repo.updateImportedWorkerData).not.toHaveBeenCalled();
      expect(repo.create).toHaveBeenCalled();
    });
  });

  describe('Cenário 6b — Regressão: prefixes talentum_ NÃO devem acionar claim', () => {
    it('worker com authUid talentum_abc123 que tem match de phone NÃO deve retornar claim_pending', async () => {
      const workerWithTalentumUid: Worker = {
        ...mockWorker,
        authUid: 'talentum_abc123',
        email: 'talentum_abc123@enlite.import',
        id: 'f6a7b8c9-6789-4fgh-d345-6543210987fg',
      };
      const repo = makeRepository({
        findByAuthUid: jest.fn().mockResolvedValue(Result.ok(null)),
        findByEmail: jest.fn().mockResolvedValue(Result.ok(null)),
        findByPhoneCandidates: jest.fn().mockResolvedValue(Result.ok(workerWithTalentumUid)),
      });
      const useCase = new InitWorkerUseCase(repo as any);

      await useCase.execute(makeCreateDTO());

      expect(repo.updateImportedWorkerData).not.toHaveBeenCalled();
      expect(repo.create).toHaveBeenCalled();
    });
  });

  describe('Cenário 7 — Erro no findByAuthUid', () => {
    it('deve propagar o erro sem chamar outros métodos', async () => {
      const repo = makeRepository({
        findByAuthUid: jest.fn().mockResolvedValue(
          Result.fail('Erro de conexão com o banco: timeout')
        ),
      });
      const useCase = new InitWorkerUseCase(repo as any);

      const result = await useCase.execute(makeCreateDTO());

      expect(result.isFailure).toBe(true);
      expect(result.error).toBe('Erro de conexão com o banco: timeout');
      expect(repo.findByEmail).not.toHaveBeenCalled();
      expect(repo.create).not.toHaveBeenCalled();
    });
  });

  describe('Cenário 8 — Erro no findByEmail', () => {
    it('deve propagar o erro sem chamar create', async () => {
      const repo = makeRepository({
        findByAuthUid: jest.fn().mockResolvedValue(Result.ok(null)),
        findByEmail: jest.fn().mockResolvedValue(
          Result.fail('Query inválida: coluna email não existe')
        ),
      });
      const useCase = new InitWorkerUseCase(repo as any);

      const result = await useCase.execute(makeCreateDTO());

      expect(result.isFailure).toBe(true);
      expect(result.error).toBe('Query inválida: coluna email não existe');
      expect(repo.create).not.toHaveBeenCalled();
    });
  });

  describe('Cenário 9 — Erro no updateAuthUid', () => {
    it('deve propagar o erro do repositório ao tentar reconciliar authUid', async () => {
      const workerWithDifferentUid: Worker = {
        ...mockWorker,
        authUid: 'uid-anterior-do-firebase',
      };
      const repo = makeRepository({
        findByAuthUid: jest.fn().mockResolvedValue(Result.ok(null)),
        findByEmail: jest.fn().mockResolvedValue(Result.ok(workerWithDifferentUid)),
        updateAuthUid: jest.fn().mockResolvedValue(
          Result.fail('Falha ao atualizar authUid: constraint violation')
        ),
      });
      const useCase = new InitWorkerUseCase(repo as any);

      const result = await useCase.execute(makeCreateDTO());

      expect(result.isFailure).toBe(true);
      expect(result.error).toBe('Falha ao atualizar authUid: constraint violation');
    });
  });

  describe('Cenário 10 — Preservação do phone do worker existente', () => {
    const EXISTING_PHONE = '+5491157983978';
    const PAYLOAD_PHONE = '+5491199990000';

    it('worker existente COM phone: o phone original deve ser preservado após reconexão por email', async () => {
      const workerWithPhone: Worker = {
        ...mockWorker,
        authUid: 'oldAuthUid111',
        phone: EXISTING_PHONE,
        id: 'f1a2b3c4-0001-4000-a000-000000000001',
      };
      const updatedWorker: Worker = {
        ...workerWithPhone,
        authUid: REAL_AUTH_UID,
        phone: EXISTING_PHONE,
      };
      const repo = makeRepository({
        findByAuthUid: jest.fn().mockResolvedValue(Result.ok(null)),
        findByEmail: jest.fn().mockResolvedValue(Result.ok(workerWithPhone)),
        updateAuthUid: jest.fn().mockResolvedValue(Result.ok(updatedWorker)),
      });
      const useCase = new InitWorkerUseCase(repo as any);

      const result = await useCase.execute(makeCreateDTO({ phone: PAYLOAD_PHONE }));

      expect(result.isSuccess).toBe(true);
      expect(repo.updateAuthUid).toHaveBeenCalledWith(
        workerWithPhone.id, REAL_AUTH_UID, undefined, undefined
      );
      const output = result.getValue();
      if (output.status === 'ok') {
        expect(output.worker.phone).toBe(EXISTING_PHONE);
      }
    });

    it('worker existente SEM phone: o phone do payload deve preencher após reconexão por email', async () => {
      const workerWithoutPhone: Worker = {
        ...mockWorker,
        authUid: 'oldAuthUid222',
        phone: undefined,
        id: 'f1a2b3c4-0002-4000-a000-000000000002',
      };
      const updatedWorker: Worker = {
        ...workerWithoutPhone,
        authUid: REAL_AUTH_UID,
        phone: PAYLOAD_PHONE,
      };
      const repo = makeRepository({
        findByAuthUid: jest.fn().mockResolvedValue(Result.ok(null)),
        findByEmail: jest.fn().mockResolvedValue(Result.ok(workerWithoutPhone)),
        updateAuthUid: jest.fn().mockResolvedValue(Result.ok(updatedWorker)),
      });
      const useCase = new InitWorkerUseCase(repo as any);

      const result = await useCase.execute(makeCreateDTO({ phone: PAYLOAD_PHONE }));

      expect(result.isSuccess).toBe(true);
      expect(repo.updateAuthUid).toHaveBeenCalledWith(
        workerWithoutPhone.id, REAL_AUTH_UID, PAYLOAD_PHONE, undefined
      );
    });

    it('worker NOVO: phone do payload deve ser gravado normalmente', async () => {
      const NEW_PHONE = '+5491177778888';
      const createdWorker: Worker = {
        ...mockWorker,
        authUid: REAL_AUTH_UID,
        phone: NEW_PHONE,
        id: 'f1a2b3c4-0003-4000-a000-000000000003',
      };
      const repo = makeRepository({
        findByAuthUid: jest.fn().mockResolvedValue(Result.ok(null)),
        findByEmail: jest.fn().mockResolvedValue(Result.ok(null)),
        findByPhoneCandidates: jest.fn().mockResolvedValue(Result.ok(null)),
        create: jest.fn().mockResolvedValue(Result.ok(createdWorker)),
      });
      const useCase = new InitWorkerUseCase(repo as any);

      const result = await useCase.execute(makeCreateDTO({ phone: NEW_PHONE }));

      expect(result.isSuccess).toBe(true);
      expect(repo.create).toHaveBeenCalledWith(
        expect.objectContaining({ phone: NEW_PHONE })
      );
    });
  });

  describe('Cenário 11 — Erro no create', () => {
    it('deve propagar o erro', async () => {
      const repo = makeRepository({
        create: jest.fn().mockResolvedValue(
          Result.fail('INSERT falhou: duplicate key value violates unique constraint')
        ),
      });
      const useCase = new InitWorkerUseCase(repo as any);

      const result = await useCase.execute(makeCreateDTO());

      expect(result.isFailure).toBe(true);
      expect(result.error).toContain('duplicate key');
    });
  });

  describe('Cenário 13 — Reconciliação com variações de formato de telefone', () => {
    const importedWorkerWithCanonical: Worker = {
      ...mockWorker,
      authUid: IMPORTED_AUTH_UID_ANACARE,
      email: 'importado@anacareimport.invalid',
      phone: '5491155555555',
      id: 'aa000001-0000-4000-a000-000000000001',
    };

    it('deve retornar claim_pending quando phone chega com prefixo "+" (ex: +5491155555555)', async () => {
      const twilio = makeTwilioVerify();
      const repo = makeRepository({
        findByAuthUid: jest.fn().mockResolvedValue(Result.ok(null)),
        findByEmail: jest.fn().mockResolvedValue(Result.ok(null)),
        findByPhoneCandidates: jest.fn().mockResolvedValue(Result.ok(importedWorkerWithCanonical)),
      });
      const useCase = new InitWorkerUseCase(repo as any, new TwilioVerifyOtpAdapter(twilio as any));

      const result = await useCase.execute(makeCreateDTO({ phone: '+5491155555555' }));

      expect(result.isSuccess).toBe(true);
      expect(result.getValue().status).toBe('claim_pending');
      expect(repo.findByPhoneCandidates).toHaveBeenCalled();
      expect(repo.create).not.toHaveBeenCalled();
    });

    it('deve retornar claim_pending quando phone chega em formato local de 10 dígitos (ex: 1155555555)', async () => {
      const twilio = makeTwilioVerify();
      const repo = makeRepository({
        findByAuthUid: jest.fn().mockResolvedValue(Result.ok(null)),
        findByEmail: jest.fn().mockResolvedValue(Result.ok(null)),
        findByPhoneCandidates: jest.fn().mockResolvedValue(Result.ok(importedWorkerWithCanonical)),
      });
      const useCase = new InitWorkerUseCase(repo as any, new TwilioVerifyOtpAdapter(twilio as any));

      const result = await useCase.execute(makeCreateDTO({ phone: '1155555555' }));

      expect(result.isSuccess).toBe(true);
      expect(result.getValue().status).toBe('claim_pending');
    });

    it('phone com 8 dígitos NÃO deve disparar busca por candidatos', async () => {
      const repo = makeRepository({
        findByAuthUid: jest.fn().mockResolvedValue(Result.ok(null)),
        findByEmail: jest.fn().mockResolvedValue(Result.ok(null)),
      });
      const useCase = new InitWorkerUseCase(repo as any);

      await useCase.execute(makeCreateDTO({ phone: '12345678' }));

      expect(repo.findByPhoneCandidates).not.toHaveBeenCalled();
      expect(repo.create).toHaveBeenCalled();
    });

    it('phone nulo NÃO deve disparar busca — deve ir direto para create', async () => {
      const repo = makeRepository({
        findByAuthUid: jest.fn().mockResolvedValue(Result.ok(null)),
        findByEmail: jest.fn().mockResolvedValue(Result.ok(null)),
      });
      const useCase = new InitWorkerUseCase(repo as any);

      await useCase.execute(makeCreateDTO({ phone: undefined }));

      expect(repo.findByPhoneCandidates).not.toHaveBeenCalled();
      expect(repo.create).toHaveBeenCalled();
    });

    it('quando data.phone é vazio mas data.whatsappPhone não, deve usar whatsappPhone para busca', async () => {
      const twilio = makeTwilioVerify();
      const repo = makeRepository({
        findByAuthUid: jest.fn().mockResolvedValue(Result.ok(null)),
        findByEmail: jest.fn().mockResolvedValue(Result.ok(null)),
        findByPhoneCandidates: jest.fn().mockResolvedValue(Result.ok(importedWorkerWithCanonical)),
      });
      const useCase = new InitWorkerUseCase(repo as any, new TwilioVerifyOtpAdapter(twilio as any));

      const result = await useCase.execute(
        makeCreateDTO({ phone: undefined, whatsappPhone: '+5491155555555' })
      );

      expect(result.isSuccess).toBe(true);
      expect(result.getValue().status).toBe('claim_pending');
      expect(repo.findByPhoneCandidates).toHaveBeenCalled();
      expect(repo.create).not.toHaveBeenCalled();
    });

    it('quando data.phone e data.whatsappPhone ambos presentes, phone tem prioridade', async () => {
      const phoneCallArgs: string[][] = [];
      const repo = makeRepository({
        findByAuthUid: jest.fn().mockResolvedValue(Result.ok(null)),
        findByEmail: jest.fn().mockResolvedValue(Result.ok(null)),
        findByPhoneCandidates: jest.fn().mockImplementation((candidates: string[]) => {
          phoneCallArgs.push(candidates);
          return Promise.resolve(Result.ok(null));
        }),
      });
      const useCase = new InitWorkerUseCase(repo as any);

      await useCase.execute(
        makeCreateDTO({ phone: '1155555555', whatsappPhone: '1166666666' })
      );

      expect(repo.findByPhoneCandidates).toHaveBeenCalledTimes(1);
      const calledCandidates = phoneCallArgs[0];
      expect(calledCandidates.some(c => c.includes('5555'))).toBe(true);
      expect(calledCandidates.some(c => c.includes('6666') && !c.includes('5555'))).toBe(false);
    });
  });

  describe('init pelo app cria a ficha como a web (reverte a parte "conta sem ficha" da D734)', () => {
    it('T-F0b-42 sem ficha por uid, e-mail nem telefone, com appLogin: cria a ficha e devolve ok', async () => {
      const repo = makeRepository();
      const result = await new InitWorkerUseCase(repo as any).execute({ ...makeCreateDTO({ phone: undefined }), appLogin: true });
      expect(result.getValue()).toMatchObject({ status: 'ok' });
      expect(repo.create).toHaveBeenCalledTimes(1);
    });

    it('T-F0b-42 ficha com o e-mail do token: religa como hoje (não cria outra)', async () => {
      const repo = makeRepository({ findByEmail: jest.fn().mockResolvedValue(Result.ok({ ...mockWorker, authUid: 'outro-uid' })) });
      const result = await new InitWorkerUseCase(repo as any).execute({ ...makeCreateDTO({ phone: undefined }), appLogin: true });
      expect(result.getValue()).toEqual({ status: 'ok', worker: mockWorker });
      expect(repo.updateAuthUid).toHaveBeenCalledTimes(1);
      expect(repo.create).not.toHaveBeenCalled();
    });
  });

  describe('requesterUid e recusas do port no claim por telefone', () => {
    const fichaImportada: Worker = {
      ...mockWorker, id: 'a1b2c3d4-0000-4000-8000-0000000000dd', authUid: IMPORTED_AUTH_UID_ANACARE,
      email: 'importado@anacareimport.invalid', phone: '+5491155261243',
    };
    const repoComFicha = () => makeRepository({
      findByAuthUid: jest.fn().mockResolvedValue(Result.ok(null)),
      findByEmail: jest.fn().mockResolvedValue(Result.ok(null)),
      findByPhoneCandidates: jest.fn().mockResolvedValue(Result.ok(fichaImportada)),
    });
    const portDuble = (start: jest.Mock) => ({ start, check: jest.fn(), cancel: jest.fn() });

    it('requesterUid = uid do token no otp.start', async () => {
      const start = jest.fn().mockResolvedValue({ challengeId: 'ch-1' });
      await new InitWorkerUseCase(repoComFicha() as any, portDuble(start) as any).execute(makeCreateDTO({ authUid: 'uid-teste-init' }));
      expect(start).toHaveBeenCalledWith(expect.objectContaining({ requesterUid: 'uid-teste-init' }));
    });

    it('o port que lança PHONE_COUNTRY_NOT_SUPPORTED vira Result.fail com esse código (não TWILIO_ERROR)', async () => {
      const start = jest.fn().mockRejectedValue(new Error('PHONE_COUNTRY_NOT_SUPPORTED'));
      const result = await new InitWorkerUseCase(repoComFicha() as any, portDuble(start) as any).execute(makeCreateDTO());
      expect(result.error).toBe('PHONE_COUNTRY_NOT_SUPPORTED');
    });

    it.each(['RATE_LIMITED', 'OTP_CHANNEL_UNAVAILABLE'])('%s do port segue como antes', async (code) => {
      const start = jest.fn().mockRejectedValue(new Error(code));
      const result = await new InitWorkerUseCase(repoComFicha() as any, portDuble(start) as any).execute(makeCreateDTO());
      expect(result.error).toBe(code);
    });
  });
});
