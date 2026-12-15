import { createHash } from 'crypto';
import { readFileSync } from 'fs';
import { join } from 'path';
import type { Pool } from 'pg';
import { WorkerNotEligibleError } from '../../domain/WorkerApplicationEligibility';
import {
  ReadPrescreeningEligibilityUseCase,
  EligibilityUnavailableError,
  type EligibilityDeps,
} from '../ReadPrescreeningEligibilityUseCase';

const db = { query: jest.fn() } as unknown as Pool;
const input = { workerId: 'worker-1', jobPostingId: 'job-1' };

function build(over: Partial<{
  assert: () => Promise<void>;
  missing: string[] | null;
  applicability: 'APPLICABLE' | 'DE_BAJA' | 'NOT_PUBLISHABLE' | 'NO_QUESTIONNAIRE';
}> = {}) {
  const deps = {
    assertWorkerCanApply: jest.fn(over.assert ?? (async () => undefined)),
    readWorkerMissingFields: jest.fn(async () => (over.missing === undefined ? [] : over.missing)),
    readVacancyApplicability: jest.fn(async () => over.applicability ?? 'APPLICABLE'),
  };
  return { deps, uc: new ReadPrescreeningEligibilityUseCase(deps as unknown as EligibilityDeps) };
}
const notEligible = (reason: 'worker_not_found' | 'registration_incomplete' | 'worker_disabled') => async () => {
  throw new WorkerNotEligibleError('worker-1', reason, null);
};

describe('ReadPrescreeningEligibilityUseCase', () => {
  it('cadastro completo: canApply true e missingFields []', async () => {
    const { uc } = build();
    expect((await uc.execute(db, input)).worker).toEqual({ id: 'worker-1', canApply: true, missingFields: [] });
  });

  it('canApply true traz o id da prestadora; canApply false não traz', async () => {
    const ok = await build().uc.execute(db, input);
    expect(ok.worker.id).toBe('worker-1');
    const no = await build({ assert: notEligible('registration_incomplete'), missing: ['phone'] }).uc.execute(db, input);
    expect(no.worker).not.toHaveProperty('id');
  });

  it('cadastro incompleto: canApply false e missingFields = o que readWorkerMissingFields devolveu', async () => {
    const { uc } = build({ assert: notEligible('registration_incomplete'), missing: ['phone', 'worker_documents'] });
    expect((await uc.execute(db, input)).worker).toEqual({ canApply: false, missingFields: ['phone', 'worker_documents'] });
  });

  it('cadastro desabilitado: canApply false, missingFields [] e 0 leitura de campos', async () => {
    const { uc, deps } = build({ assert: notEligible('worker_disabled') });
    expect((await uc.execute(db, input)).worker).toEqual({ canApply: false, missingFields: [] });
    expect(deps.readWorkerMissingFields).toHaveBeenCalledTimes(0);
  });

  it('worker_not_found: canApply false', async () => {
    const { uc } = build({ assert: notEligible('worker_not_found'), missing: ['x'] });
    expect((await uc.execute(db, input)).worker.canApply).toBe(false);
  });

  it('missingFields não apurado (null): EligibilityUnavailableError', async () => {
    const { uc } = build({ assert: notEligible('registration_incomplete'), missing: null });
    await expect(uc.execute(db, input)).rejects.toBeInstanceOf(EligibilityUnavailableError);
  });

  it('vaga APPLICABLE: accepts true e reason APPLICABLE', async () => {
    const { uc } = build({ applicability: 'APPLICABLE' });
    expect((await uc.execute(db, input)).vacancy).toEqual({ accepts: true, reason: 'APPLICABLE' });
  });

  it('vaga DE_BAJA: accepts false e reason DE_BAJA', async () => {
    const { uc } = build({ applicability: 'DE_BAJA' });
    expect((await uc.execute(db, input)).vacancy).toEqual({ accepts: false, reason: 'DE_BAJA' });
  });

  it('vaga NOT_PUBLISHABLE (inclui inexistente): accepts false', async () => {
    const { uc } = build({ applicability: 'NOT_PUBLISHABLE' });
    expect((await uc.execute(db, input)).vacancy).toEqual({ accepts: false, reason: 'NOT_PUBLISHABLE' });
  });

  it('DF-6 sem recibo: a resposta INTEIRA é a fixture que o serviço consome (sha256 igual ao do serviço)', async () => {
    const f = join(__dirname, '..', '..', '..', '..', '..', 'tests/fixtures/eligibility-copy-not-loaded.json');
    expect(createHash('sha256').update(readFileSync(f)).digest('hex')).toBe(
      '15a5420875adfbe05daf8dfd0e71777a7bed54e2c1a9d855b646e0c259c553dc',
    );
    const { uc } = build({ applicability: 'NO_QUESTIONNAIRE' });
    expect(JSON.parse(JSON.stringify(await uc.execute(db, { ...input, workerId: '11111111-1111-4111-8111-111111111111' })))).toEqual(JSON.parse(readFileSync(f, 'utf8')));
  });

  it('vaga NO_QUESTIONNAIRE (sem recibo): accepts true e reason COPY_NOT_LOADED (DF-6)', async () => {
    const { uc } = build({ applicability: 'NO_QUESTIONNAIRE' });
    expect((await uc.execute(db, input)).vacancy).toEqual({ accepts: true, reason: 'COPY_NOT_LOADED' });
  });

  it('as duas respostas são independentes: cadastro incompleto e vaga APPLICABLE dão canApply false e accepts true; cada dependência é chamada 1 vez com os argumentos recebidos', async () => {
    const { uc, deps } = build({ assert: notEligible('registration_incomplete'), missing: ['phone'], applicability: 'APPLICABLE' });
    const r = await uc.execute(db, input);
    expect(r.worker.canApply).toBe(false);
    expect(r.vacancy.accepts).toBe(true);
    expect(deps.assertWorkerCanApply).toHaveBeenCalledTimes(1);
    expect(deps.assertWorkerCanApply).toHaveBeenCalledWith(db, 'worker-1');
    expect(deps.readWorkerMissingFields).toHaveBeenCalledTimes(1);
    expect(deps.readWorkerMissingFields).toHaveBeenCalledWith(db, 'worker-1');
    expect(deps.readVacancyApplicability).toHaveBeenCalledTimes(1);
    expect(deps.readVacancyApplicability).toHaveBeenCalledWith(db, 'job-1');
  });
});
