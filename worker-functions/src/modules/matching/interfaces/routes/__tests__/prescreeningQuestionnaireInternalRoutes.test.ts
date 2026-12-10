import express from 'express';
import request from 'supertest';
import * as logging from '@shared/logging';
import { createPrescreeningQuestionnaireInternalRoutes } from '../prescreeningQuestionnaireInternalRoutes';
import {
  JobPostingNotFoundError,
  NoQuestionsToLoadError,
  PrescreeningServiceUnavailableError,
  QuestionnaireCopyMismatchError,
} from '../../../application/ports/PrescreeningQuestionnairePort';

const JOB = '11111111-1111-4111-8111-111111111101';
const mk = (execute: jest.Mock) => {
  const app = express();
  app.use(express.json());
  app.use('/api/internal', createPrescreeningQuestionnaireInternalRoutes({ execute }));
  return app;
};
const post = (app: express.Express, id = JOB) => request(app).post(`/api/internal/prescreening/job-postings/${id}/load`);

describe('prescreeningQuestionnaireInternalRoutes', () => {
  let errSpy: jest.SpyInstance;
  beforeEach(() => { errSpy = jest.spyOn(logging, 'reportError').mockImplementation(() => undefined); });
  afterEach(() => errSpy.mockRestore());

  it('200 {jobPostingId, version, questionCount} e 1 chamada', async () => {
    const execute = jest.fn().mockResolvedValue({ jobPostingId: JOB, version: 3, questionCount: 5 });
    const res = await post(mk(execute));
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ jobPostingId: JOB, version: 3, questionCount: 5 });
    expect(execute).toHaveBeenCalledTimes(1);
    expect(execute).toHaveBeenCalledWith(JOB);
  });

  it('id que não é uuid → 400 e 0 chamada', async () => {
    const execute = jest.fn();
    const res = await post(mk(execute), 'nao-e-uuid');
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: 'Invalid jobPostingId' });
    expect(execute).not.toHaveBeenCalled();
  });

  it('JobPostingNotFoundError → 404', async () => {
    const res = await post(mk(jest.fn().mockRejectedValue(new JobPostingNotFoundError())));
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: 'Job posting not found' });
  });

  it('NoQuestionsToLoadError → 409 NO_QUESTIONS', async () => {
    const res = await post(mk(jest.fn().mockRejectedValue(new NoQuestionsToLoadError())));
    expect(res.status).toBe(409);
    expect(res.body).toEqual({ error: 'No questions', code: 'NO_QUESTIONS' });
  });

  it('QuestionnaireCopyMismatchError → 502 COPY_MISMATCH com fields e sem texto', async () => {
    const res = await post(mk(jest.fn().mockRejectedValue(new QuestionnaireCopyMismatchError(['2.weight']))));
    expect(res.status).toBe(502);
    expect(res.body).toEqual({ error: 'Copy mismatch', code: 'COPY_MISMATCH', fields: ['2.weight'] });
  });

  it('PrescreeningServiceUnavailableError → 503 com o reason', async () => {
    const res = await post(mk(jest.fn().mockRejectedValue(new PrescreeningServiceUnavailableError('sem_url'))));
    expect(res.status).toBe(503);
    expect(res.body).toEqual({ error: 'Prescreening service unavailable', code: 'PRESCREENING_SERVICE_UNAVAILABLE', reason: 'sem_url' });
  });

  it('erro inesperado → 500 com corpo fixo, sem a mensagem', async () => {
    const res = await post(mk(jest.fn().mockRejectedValue(new Error('PERGUNTA-SENTINELA-01 vazou'))));
    expect(res.status).toBe(500);
    expect(res.body).toEqual({ error: 'Processing failed' });
    expect(JSON.stringify(errSpy.mock.calls[0][1])).not.toContain('SENTINELA');
  });
});
