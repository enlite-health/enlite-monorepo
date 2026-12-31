import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { vacancyPublicUrl, vacancyPrescreeningUrl } from '../vacancyUrls';

describe('vacancyUrls (spec 120)', () => {
  const originalFrontendUrl = process.env.FRONTEND_URL;
  beforeEach(() => { delete process.env.FRONTEND_URL; });
  afterAll(() => {
    if (originalFrontendUrl === undefined) delete process.env.FRONTEND_URL;
    else process.env.FRONTEND_URL = originalFrontendUrl;
  });

  it('uses FRONTEND_URL when set, so a stage link never opens production', () => {
    process.env.FRONTEND_URL = 'https://qas.enlite.health/';
    expect(vacancyPublicUrl('job-1')).toBe('https://qas.enlite.health/vacantes/job-1');
    expect(vacancyPrescreeningUrl('job-1')).toBe('https://qas.enlite.health/vacantes/job-1/prescreening');
  });

  it('monta a URL pública e a do pré-screening a partir da mesma base', () => {
    expect(vacancyPublicUrl('job-1')).toBe('https://app.enlite.health/vacantes/job-1');
    expect(vacancyPrescreeningUrl('job-1')).toBe('https://app.enlite.health/vacantes/job-1/prescreening');
  });

  // CA-15: o literal só pode existir em vacancyUrls.ts (código de produção; testes podem citar a URL esperada).
  it('CA-15: nenhum arquivo de produção, fora de vacancyUrls.ts, cola o literal da base', () => {
    const src = path.resolve(__dirname, '../../..');
    let out = '';
    try {
      out = execFileSync(
        'git',
        ['grep', '-nF', 'app.enlite.health/vacantes', '--', '.', ':(exclude)**/__tests__/**', ':(exclude)**/vacancyUrls.ts'],
        { cwd: src, encoding: 'utf8' },
      );
    } catch (e) {
      if ((e as { status?: number }).status !== 1) throw e; // status 1 = nenhuma ocorrência
    }
    expect(out.trim().split('\n').filter(Boolean)).toEqual([]);
  });
});
