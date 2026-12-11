import http from 'http';
import type { AddressInfo } from 'net';
import { HttpPrescreeningQuestionnaireClient, prescreeningServiceOptsFromEnv } from '../HttpPrescreeningQuestionnaireClient';
import { PrescreeningServiceUnavailableError } from '../../application/ports/PrescreeningQuestionnairePort';
import type { QuestionnaireCopyQuestion } from '../../domain/prescreeningQuestionnaireCopy';

const JOB = '11111111-1111-4111-8111-111111111101';
type Handler = (req: http.IncomingMessage, body: string, res: http.ServerResponse) => void;

let server: http.Server;
let url: string;
let handler: Handler;
let seen: { method?: string; path?: string; auth?: string | string[]; body?: string };

beforeAll(async () => {
  server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      seen = { method: req.method, path: req.url, auth: req.headers.authorization, body };
      handler(req, body, res);
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
});
afterAll(() => new Promise<void>((r) => { (server as http.Server & { closeAllConnections?: () => void }).closeAllConnections?.(); server.close(() => r()); }));

const questions: QuestionnaireCopyQuestion[] = [{
  position: 1, text: 'PERGUNTA-SENTINELA-01', expectedResponse: 'ESPERADA-SENTINELA-01',
  weight: 5, required: true, analyzed: true, earlyStoppage: false, responseTypes: ['text'], lowAnchor: 'EXEMPLO-SENTINELA-01',
}];
// o serviço devolve a cópia SEM lowAnchor; o zod `.strict()` da resposta não muda (D-22)
const stored = { jobPostingId: JOB, version: 2, publishedAt: '2026-12-09T10:00:00.000Z', questions: questions.map(({ lowAnchor: _drop, ...q }) => q) };
const reply = (status: number, payload: unknown): Handler => (_q, _b, res) => {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(payload));
};
const mk = (over: Partial<ConstructorParameters<typeof HttpPrescreeningQuestionnaireClient>[0]> = {}) =>
  new HttpPrescreeningQuestionnaireClient({ baseUrl: url, idToken: async () => ({ Authorization: 'Bearer tok-oidc' }), timeoutMs: 300, ...over });
const reason = async (p: Promise<unknown>): Promise<string> => {
  const e = await p.catch((x) => x);
  expect(e).toBeInstanceOf(PrescreeningServiceUnavailableError);
  return (e as PrescreeningServiceUnavailableError).reason;
};

describe('HttpPrescreeningQuestionnaireClient', () => {
  it('PUT no caminho /internal/v1/job-postings/<id>/questionnaire com Authorization Bearer e corpo cujas únicas chaves são ["questions"]', async () => {
    handler = reply(200, stored);
    await mk().putQuestionnaire(JOB, questions);
    expect(seen.method).toBe('PUT');
    expect(seen.path).toBe(`/internal/v1/job-postings/${JOB}/questionnaire`);
    expect(seen.auth).toBe('Bearer tok-oidc');
    expect(Object.keys(JSON.parse(seen.body as string))).toEqual(['questions']);
  });

  it('o corpo enviado leva lowAnchor; a resposta sem lowAnchor continua valendo (D-22)', async () => {
    handler = reply(200, stored);
    await mk().putQuestionnaire(JOB, questions);
    expect(JSON.parse(seen.body as string).questions[0].lowAnchor).toBe('EXEMPLO-SENTINELA-01');
  });

  it('200 válido devolve a cópia', async () => {
    handler = reply(200, stored);
    expect(await mk().putQuestionnaire(JOB, questions)).toEqual(stored);
  });

  it('sem URL → sem_url e 0 fetch', async () => {
    const fetchImpl = jest.fn();
    expect(await reason(mk({ baseUrl: undefined, fetchImpl }).putQuestionnaire(JOB, questions))).toBe('sem_url');
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('sem id token → sem_id_token', async () => {
    expect(await reason(mk({ idToken: async () => { throw new Error('x'); } }).putQuestionnaire(JOB, questions))).toBe('sem_id_token');
  });

  it('503 do serviço → http_503', async () => {
    handler = reply(503, {});
    expect(await reason(mk().putQuestionnaire(JOB, questions))).toBe('http_503');
  });

  it('servidor que não responde → timeout', async () => {
    handler = () => { /* nunca responde */ };
    expect(await reason(mk({ timeoutMs: 100 }).putQuestionnaire(JOB, questions))).toBe('timeout');
  });

  it('conexão recusada → rede', async () => {
    expect(await reason(mk({ baseUrl: 'http://127.0.0.1:1' }).putQuestionnaire(JOB, questions))).toBe('rede');
  });

  it('200 com corpo fora do contrato → resposta_invalida', async () => {
    handler = reply(200, { ...stored, version: 0 });
    expect(await reason(mk().putQuestionnaire(JOB, questions))).toBe('resposta_invalida');
    handler = reply(200, { ...stored, extra: 1 });
    expect(await reason(mk().putQuestionnaire(JOB, questions))).toBe('resposta_invalida');
  });

  it('PRESCREENING_AUTH=none vale fora de produção e é ignorado com NODE_ENV=production', () => {
    expect(prescreeningServiceOptsFromEnv({ PRESCREENING_AUTH: 'none', NODE_ENV: 'test' } as NodeJS.ProcessEnv).authNone).toBe(true);
    expect(prescreeningServiceOptsFromEnv({ PRESCREENING_AUTH: 'none', NODE_ENV: 'production' } as NodeJS.ProcessEnv).authNone).toBe(false);
    expect(prescreeningServiceOptsFromEnv({ PRESCREENING_SERVICE_URL: 'http://x', PRESCREENING_SERVICE_TIMEOUT_MS: '1234' } as NodeJS.ProcessEnv))
      .toMatchObject({ baseUrl: 'http://x', timeoutMs: 1234 });
  });
});
