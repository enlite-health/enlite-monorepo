/**
 * JobsController — porta do raspador de vagas (T287, card #72)
 *
 * O adapter real (JobScraperService: URL fixa + axios.get direto) é criado só na
 * montagem (src/index.ts, src/jobs-only.ts). O handler recebe a porta de fora.
 * Estes testes injetam um stub e provam 0 chamada HTTP real. Morrem se o handler
 * voltar a instanciar o adapter real dentro do controller.
 */

jest.mock('axios', () => ({ __esModule: true, default: { get: jest.fn() } }));

import axios from 'axios';
import type { JobsController as JobsControllerType } from '../../../src/modules/worker/interfaces/controllers/JobsController';
import type { Job } from '../../../src/modules/worker/infrastructure/scraper/JobScraperService';

const mockAxiosGet = axios.get as unknown as jest.Mock;

const JOB = { code: 'ENL-1', title: 'Stub job' } as unknown as Job;

function mockRes() {
  const res: any = {};
  res.status = jest.fn().mockReturnValue(res);
  res.json = jest.fn().mockReturnValue(res);
  return res;
}

// O cache do controller é de módulo: módulo novo por teste.
function novoController(scraper: { scrapeJobs: jest.Mock }): JobsControllerType {
  let C: typeof JobsControllerType;
  jest.isolateModules(() => {
    C = require('../../../src/modules/worker/interfaces/controllers/JobsController').JobsController;
  });
  return new C!(scraper);
}

describe('JobsController — scraper injetado (T287)', () => {
  beforeEach(() => {
    mockAxiosGet.mockReset();
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it('getJobs usa SÓ o scraper injetado: 1 chamada ao stub, 0 axios.get', async () => {
    const stub = { scrapeJobs: jest.fn().mockResolvedValue([JOB]) };
    const res = mockRes();

    await novoController(stub).getJobs({} as never, res);

    expect(stub.scrapeJobs).toHaveBeenCalledTimes(1);
    expect(mockAxiosGet).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({ success: true, data: [JOB], cached: false, count: 1 });
  });

  it('refreshJobs usa SÓ o scraper injetado: 1 chamada ao stub, 0 axios.get', async () => {
    const stub = { scrapeJobs: jest.fn().mockResolvedValue([JOB]) };
    const res = mockRes();

    await novoController(stub).refreshJobs({} as never, res);

    expect(stub.scrapeJobs).toHaveBeenCalledTimes(1);
    expect(mockAxiosGet).not.toHaveBeenCalled();
    expect(res.json).toHaveBeenCalledWith({ success: true, data: [JOB], count: 1 });
  });

  it('erro do scraper segue o mesmo tratamento: 500 sem cache', async () => {
    const stub = { scrapeJobs: jest.fn().mockRejectedValue(new Error('boom')) };
    const res = mockRes();

    await novoController(stub).getJobs({} as never, res);

    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith({ success: false, error: 'Failed to fetch jobs', message: 'boom' });
    expect(mockAxiosGet).not.toHaveBeenCalled();
  });
});
