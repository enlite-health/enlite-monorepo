import { SavePersonalInfoUseCase } from '../SavePersonalInfoUseCase';
import { Result } from '@shared/utils/Result';

const baseWorker = {
  id: 'worker-123',
  authUid: 'auth-123',
  email: 'test@example.com',
  currentStep: 1,
  status: 'INCOMPLETE_REGISTER',
  country: 'AR',
  timezone: 'UTC',
  registrationCompleted: false,
  createdAt: new Date(),
  updatedAt: new Date(),
};

const makeRepository = (worker: Record<string, unknown>) => ({
  findById: jest.fn().mockResolvedValue(Result.ok(worker)),
  updatePersonalInfo: jest.fn().mockResolvedValue(Result.ok(worker)),
  findByPhoneCandidates: jest.fn().mockResolvedValue(Result.ok(null)),
  recalculateStatus: jest.fn().mockResolvedValue(null),
});

const payload = {
  workerId: 'worker-123',
  firstName: 'Gabriel',
  lastName: 'Stein',
  termsAccepted: true,
  privacyAccepted: true,
};

describe('SavePersonalInfoUseCase — troca de telefone sem código (emenda §6, AC-15)', () => {
  it('T-F3c-144 phone diferente do atual numa ficha com telefone: recusado com código estável e nada gravado', async () => {
    const repo = makeRepository({ ...baseWorker, phone: '5491100000000' });
    const useCase = new SavePersonalInfoUseCase(repo as any);

    const result = await useCase.execute({ ...payload, phone: '1151265663' } as any);

    expect(result.isFailure).toBe(true);
    expect(result.error).toBe('PHONE_CHANGE_REQUIRES_VERIFICATION');
    expect(repo.updatePersonalInfo).not.toHaveBeenCalled();
    expect(repo.recalculateStatus).not.toHaveBeenCalled();
  });

  it('T-F3c-144 phone igual ao atual (mesmo em outro formato): aceito sem troca', async () => {
    const repo = makeRepository({ ...baseWorker, phone: '1151265663' });
    const useCase = new SavePersonalInfoUseCase(repo as any);

    const result = await useCase.execute({ ...payload, phone: '+5491151265663' } as any);

    expect(result.isFailure).toBe(false);
    expect(repo.updatePersonalInfo).toHaveBeenCalledWith(expect.objectContaining({ phone: '' }));
  });

  it('T-F3c-144 ficha SEM telefone: o primeiro registro segue sem código', async () => {
    const repo = makeRepository({ ...baseWorker });
    const useCase = new SavePersonalInfoUseCase(repo as any);

    const result = await useCase.execute({ ...payload, phone: '1151265663' } as any);

    expect(result.isFailure).toBe(false);
    expect(repo.updatePersonalInfo).toHaveBeenCalledWith(expect.objectContaining({ phone: '5491151265663' }));
  });

  it('account WITHOUT phone, invalid number: INVALID_PHONE and nothing is saved', async () => {
    const repo = makeRepository({ ...baseWorker });
    const result = await new SavePersonalInfoUseCase(repo as any).execute({ ...payload, phone: '+5495455550100' } as any);

    expect(result.error).toBe('INVALID_PHONE');
    expect(repo.updatePersonalInfo).not.toHaveBeenCalled();
  });

  // Achado 11: o número que o use case devolve para GRAVAR tem de ser o que o confirm do OTP grava (estrangeiro com '+').
  it('estrangeiro, ficha SEM telefone: grava com o "+" (10 dígitos não pode virar 549…)', async () => {
    const repo = makeRepository({ ...baseWorker });
    const result = await new SavePersonalInfoUseCase(repo as any).execute({ ...payload, phone: '+6421234567' } as any);

    expect(result.isFailure).toBe(false);
    expect(repo.updatePersonalInfo).toHaveBeenCalledWith(expect.objectContaining({ phone: '+6421234567' }));
  });

  it('estrangeiro, mesmo número já gravado com "+": aceito sem troca (não acusa "mudou")', async () => {
    const repo = makeRepository({ ...baseWorker, phone: '+6421234567' });
    const result = await new SavePersonalInfoUseCase(repo as any).execute({ ...payload, phone: '+6421234567' } as any);

    expect(result.isFailure).toBe(false);
    expect(repo.updatePersonalInfo).toHaveBeenCalledWith(expect.objectContaining({ phone: '' }));
  });

  it('estrangeiro com outro número numa ficha com telefone: continua exigindo verificação', async () => {
    const repo = makeRepository({ ...baseWorker, phone: '+6421234567' });
    const result = await new SavePersonalInfoUseCase(repo as any).execute({ ...payload, phone: '+6429999999' } as any);

    expect(result.error).toBe('PHONE_CHANGE_REQUIRES_VERIFICATION');
    expect(repo.updatePersonalInfo).not.toHaveBeenCalled();
  });

  it('AR e BR não mudam: gravam em dígitos, sem "+"', async () => {
    const ar = makeRepository({ ...baseWorker });
    await new SavePersonalInfoUseCase(ar as any).execute({ ...payload, phone: '+54 9 11 5126-5663' } as any);
    expect(ar.updatePersonalInfo).toHaveBeenCalledWith(expect.objectContaining({ phone: '5491151265663' }));

    const br = makeRepository({ ...baseWorker });
    await new SavePersonalInfoUseCase(br as any).execute({ ...payload, phone: '+5511987654321' } as any);
    expect(br.updatePersonalInfo).toHaveBeenCalledWith(expect.objectContaining({ phone: '5511987654321' }));
  });
});
