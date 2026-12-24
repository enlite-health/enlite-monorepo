import { SaveServiceAreaUseCase } from '../SaveServiceAreaUseCase';
import { Result } from '@shared/utils/Result';
import type { ProfileEditAttribution } from '../../domain/profileEditSource';

const mockRecordBatch = jest.fn().mockResolvedValue(undefined);
jest.mock('../../infrastructure/ProfileChangeAuditRepository', () => ({ ProfileChangeAuditRepository: jest.fn().mockImplementation(() => ({ recordBatch: mockRecordBatch })) }));
jest.mock('@shared/database/DatabaseConnection', () => ({ DatabaseConnection: { getInstance: () => ({ getPool: () => ({}) }) } }));
const ATTR: ProfileEditAttribution = { source: 'worker_self', actorUid: 'auth-123' };

const mockWorker = {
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

const mockServiceArea = {
  id: 'sa-1',
  workerId: 'worker-123',
  address: 'Av. Corrientes 1234, Buenos Aires',
  lat: -34.603722,
  lng: -58.381592,
  serviceRadiusKm: 10,
  createdAt: new Date(),
  updatedAt: new Date(),
};

const makeWorkerRepo = (overrides = {}) => ({
  findById: jest.fn().mockResolvedValue(Result.ok(mockWorker)),
  updateStep: jest.fn().mockResolvedValue(Result.ok({ ...mockWorker, currentStep: 4 })),
  findByAuthUid: jest.fn(),
  findByEmail: jest.fn(),
  create: jest.fn(),
  updatePersonalInfo: jest.fn(),
  updateStatus: jest.fn(),
  updateAuthUid: jest.fn(),
  findByPhone: jest.fn(),
  delete: jest.fn(),
  deleteByAuthUid: jest.fn(),
  recalculateStatus: jest.fn().mockResolvedValue(null),
  ...overrides,
});

const makeServiceAreaRepo = (overrides = {}) => ({
  replaceByWorkerId: jest.fn().mockResolvedValue(Result.ok(mockServiceArea)),
  findByWorkerId: jest.fn(),
  ...overrides,
});

const serviceAreaPayload = {
  workerId: 'worker-123',
  address: 'Av. Corrientes 1234, Buenos Aires',
  addressComplement: 'Piso 3',
  serviceRadiusKm: 10,
  lat: -34.603722,
  lng: -58.381592,
};

describe('SaveServiceAreaUseCase', () => {
  describe('sucesso', () => {
    it('deve trocar a área anterior pela nova (replaceByWorkerId)', async () => {
      const workerRepo = makeWorkerRepo();
      const serviceAreaRepo = makeServiceAreaRepo();
      const useCase = new SaveServiceAreaUseCase(workerRepo as any, serviceAreaRepo as any);

      const result = await useCase.execute(serviceAreaPayload, ATTR);

      expect(result.isFailure).toBe(false);
      expect(serviceAreaRepo.replaceByWorkerId).toHaveBeenCalledWith(
        expect.objectContaining({
          workerId: 'worker-123',
          address: 'Av. Corrientes 1234, Buenos Aires',
          serviceRadiusKm: 10,
          lat: -34.603722,
          lng: -58.381592,
        })
      );
      expect(workerRepo.recalculateStatus).toHaveBeenCalledWith('worker-123', { flow: 'WIZARD_SERVICE_AREA' });
    });

    it('NÃO deve chamar updateStep — sem avanço de step na edição por abas', async () => {
      const workerRepo = makeWorkerRepo();
      const serviceAreaRepo = makeServiceAreaRepo();
      const useCase = new SaveServiceAreaUseCase(workerRepo as any, serviceAreaRepo as any);

      await useCase.execute(serviceAreaPayload, ATTR);

      expect(workerRepo.updateStep).not.toHaveBeenCalled();
    });

    it('deve retornar o worker original (não o de updateStep)', async () => {
      const workerRepo = makeWorkerRepo();
      const serviceAreaRepo = makeServiceAreaRepo();
      const useCase = new SaveServiceAreaUseCase(workerRepo as any, serviceAreaRepo as any);

      const result = await useCase.execute(serviceAreaPayload, ATTR);

      expect(result.isFailure).toBe(false);
      const returnedWorker = result.getValue();
      // currentStep deve permanecer 1 (não avançar para 4)
      expect(returnedWorker.currentStep).toBe(1);
    });

    it('deve aceitar endereço sem complemento', async () => {
      const workerRepo = makeWorkerRepo();
      const serviceAreaRepo = makeServiceAreaRepo();
      const useCase = new SaveServiceAreaUseCase(workerRepo as any, serviceAreaRepo as any);

      const result = await useCase.execute({
        workerId: 'worker-123',
        address: 'Rua sem complemento',
        serviceRadiusKm: 5,
        lat: -34.0,
        lng: -58.0,
      }, ATTR);

      expect(result.isFailure).toBe(false);
    });

    it('deve repassar city, postalCode e neighborhood ao repositório quando fornecidos', async () => {
      const workerRepo = makeWorkerRepo();
      const serviceAreaRepo = makeServiceAreaRepo();
      const useCase = new SaveServiceAreaUseCase(workerRepo as any, serviceAreaRepo as any);

      await useCase.execute({
        ...serviceAreaPayload,
        city: 'Buenos Aires',
        postalCode: 'C1043',
        neighborhood: 'Palermo',
      }, ATTR);

      expect(serviceAreaRepo.replaceByWorkerId).toHaveBeenCalledWith(
        expect.objectContaining({
          city: 'Buenos Aires',
          postalCode: 'C1043',
          neighborhood: 'Palermo',
        })
      );
    });

    it('deve passar city/postalCode/neighborhood como undefined quando não fornecidos', async () => {
      const workerRepo = makeWorkerRepo();
      const serviceAreaRepo = makeServiceAreaRepo();
      const useCase = new SaveServiceAreaUseCase(workerRepo as any, serviceAreaRepo as any);

      await useCase.execute(serviceAreaPayload, ATTR);

      expect(serviceAreaRepo.replaceByWorkerId).toHaveBeenCalledWith(
        expect.objectContaining({
          city: undefined,
          postalCode: undefined,
          neighborhood: undefined,
        })
      );
    });

    it('salvar 2x chama a troca 2x', async () => {
      const workerRepo = makeWorkerRepo();
      const serviceAreaRepo = makeServiceAreaRepo();
      const useCase = new SaveServiceAreaUseCase(workerRepo as any, serviceAreaRepo as any);

      await useCase.execute(serviceAreaPayload, ATTR);
      await useCase.execute({ ...serviceAreaPayload, serviceRadiusKm: 20 }, ATTR);

      expect(serviceAreaRepo.replaceByWorkerId).toHaveBeenCalledTimes(2);
    });
  });

  describe('complemento (D669)', () => {
    const { addressComplement: _omit, ...semComplemento } = serviceAreaPayload;
    const complementoEnviado = async (dto: Record<string, unknown>, attr: ProfileEditAttribution) => {
      const serviceAreaRepo = makeServiceAreaRepo();
      await new SaveServiceAreaUseCase(makeWorkerRepo() as any, serviceAreaRepo as any).execute(dto as any, attr);
      return serviceAreaRepo.replaceByWorkerId.mock.calls[0][0].addressComplement;
    };

    it('app sem complemento: repassa undefined (o repositório mantém o gravado)', async () => {
      expect(await complementoEnviado(semComplemento, { ...ATTR, channel: 'app' })).toBeUndefined();
    });

    it('app com complemento: repassa o novo', async () => {
      expect(await complementoEnviado(serviceAreaPayload, { ...ATTR, channel: 'app' })).toBe('Piso 3');
    });

    it('app com complemento vazio explícito: repassa o vazio (apagar)', async () => {
      expect(await complementoEnviado({ ...serviceAreaPayload, addressComplement: '' }, { ...ATTR, channel: 'app' })).toBe('');
    });

    it('Web sem complemento (campo esvaziado): repassa null = apagar, como sempre', async () => {
      expect(await complementoEnviado(semComplemento, ATTR)).toBeNull();
    });

    it('Web com complemento: repassa o novo', async () => {
      expect(await complementoEnviado(serviceAreaPayload, ATTR)).toBe('Piso 3');
    });
  });

  describe('worker não encontrado', () => {
    it('deve falhar se worker não existe', async () => {
      const workerRepo = makeWorkerRepo({
        findById: jest.fn().mockResolvedValue(Result.ok(null)),
      });
      const serviceAreaRepo = makeServiceAreaRepo();
      const useCase = new SaveServiceAreaUseCase(workerRepo as any, serviceAreaRepo as any);

      const result = await useCase.execute(serviceAreaPayload, ATTR);

      expect(result.isFailure).toBe(true);
      expect(result.error).toBe('Worker not found');
      expect(serviceAreaRepo.replaceByWorkerId).not.toHaveBeenCalled();
    });
  });

  describe('falha no repositório de área', () => {
    it('deve propagar erro do create', async () => {
      const workerRepo = makeWorkerRepo();
      const serviceAreaRepo = makeServiceAreaRepo({
        replaceByWorkerId: jest.fn().mockResolvedValue(Result.fail('Failed to create service area')),
      });
      const useCase = new SaveServiceAreaUseCase(workerRepo as any, serviceAreaRepo as any);

      const result = await useCase.execute(serviceAreaPayload, ATTR);

      expect(result.isFailure).toBe(true);
      expect(result.error).toBe('Failed to create service area');
      expect(workerRepo.updateStep).not.toHaveBeenCalled();
    });
  });

  describe('trilha (FR-53)', () => {
    beforeEach(() => mockRecordBatch.mockClear());

    it('T-F2b-05 grava endereço mascarado, sem o valor em claro', async () => {
      const serviceAreaRepo = makeServiceAreaRepo({ findByWorkerId: jest.fn().mockResolvedValue(Result.ok([])) });
      const useCase = new SaveServiceAreaUseCase(makeWorkerRepo() as any, serviceAreaRepo as any);

      await useCase.execute(serviceAreaPayload, ATTR);

      expect(mockRecordBatch).toHaveBeenCalledTimes(1);
      const entradas = mockRecordBatch.mock.calls[0][0];
      expect(entradas).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ fieldName: 'serviceAddress', oldValueRedacted: null, newValueRedacted: '***', changedBy: 'worker_self', source: 'platform' }),
        ]),
      );
      expect(JSON.stringify(entradas)).not.toContain('Corrientes');
    });

    it('T-F2b-05 não grava o que não mudou', async () => {
      const serviceAreaRepo = makeServiceAreaRepo({ findByWorkerId: jest.fn().mockResolvedValue(Result.ok([mockServiceArea])) });
      const useCase = new SaveServiceAreaUseCase(makeWorkerRepo() as any, serviceAreaRepo as any);

      await useCase.execute(serviceAreaPayload, ATTR);

      expect(mockRecordBatch).not.toHaveBeenCalled();
    });

    it('T-F2b-05 canal app vai para a coluna source', async () => {
      const serviceAreaRepo = makeServiceAreaRepo({ findByWorkerId: jest.fn().mockResolvedValue(Result.ok([])) });
      const useCase = new SaveServiceAreaUseCase(makeWorkerRepo() as any, serviceAreaRepo as any);

      await useCase.execute(serviceAreaPayload, { ...ATTR, channel: 'app' });

      expect(mockRecordBatch.mock.calls[0][0]).toEqual(expect.arrayContaining([expect.objectContaining({ source: 'app' })]));
    });

    it('T-F2b-05 falha ao ler o antes não derruba o save e pula a trilha', async () => {
      const serviceAreaRepo = makeServiceAreaRepo({ findByWorkerId: jest.fn().mockRejectedValue(new Error('db down')) });
      const useCase = new SaveServiceAreaUseCase(makeWorkerRepo() as any, serviceAreaRepo as any);

      const result = await useCase.execute(serviceAreaPayload, ATTR);

      expect(result.isFailure).toBe(false);
      expect(mockRecordBatch).not.toHaveBeenCalled();
    });
  });

  describe('sem ponto vivo no mapa — recusa ANTES de qualquer escrita (a área gravada fica)', () => {
    const casos: Array<[string, unknown, unknown]> = [
      ['0,0 (digitado sem escolher a sugestão)', 0, 0],
      ['lat ausente', undefined, -58.38],
      ['lng nula', -34.6, null],
      ['NaN', Number.NaN, -58.38],
      ['texto', '-34.6', '-58.38'],
      ['fora do domínio', 1e9, 1e9],
      ['lat > 90', 91, -58.38],
      ['lng < -180', -34.6, -181],
    ];
    beforeEach(() => mockRecordBatch.mockClear());

    it.each(casos)('%s → falha com a mensagem em espanhol e nenhum DELETE/INSERT, trilha ou recálculo', async (_nome, lat, lng) => {
      const workerRepo = makeWorkerRepo();
      const serviceAreaRepo = makeServiceAreaRepo();
      const useCase = new SaveServiceAreaUseCase(workerRepo as any, serviceAreaRepo as any);

      const result = await useCase.execute({ ...serviceAreaPayload, lat, lng } as any, ATTR);

      expect(result.isFailure).toBe(true);
      expect(result.error).toBe('No pudimos ubicar esa dirección en el mapa. Elegí la dirección en la lista de sugerencias.');
      expect(serviceAreaRepo.replaceByWorkerId).not.toHaveBeenCalled();
      expect(serviceAreaRepo.findByWorkerId).not.toHaveBeenCalled();
      expect(workerRepo.recalculateStatus).not.toHaveBeenCalled();
      expect(mockRecordBatch).not.toHaveBeenCalled();
    });

    it('controle: só um eixo zero (lat 0, lng real) é ponto válido e grava', async () => {
      const serviceAreaRepo = makeServiceAreaRepo();
      const useCase = new SaveServiceAreaUseCase(makeWorkerRepo() as any, serviceAreaRepo as any);
      const result = await useCase.execute({ ...serviceAreaPayload, lat: 0, lng: -58.38 }, ATTR);
      expect(result.isFailure).toBe(false);
      expect(serviceAreaRepo.replaceByWorkerId).toHaveBeenCalledTimes(1);
    });
  });
});
