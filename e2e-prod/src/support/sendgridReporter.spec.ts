/**
 * sendgridReporter.spec.ts — o e-mail do monitor mostra erro de globalSetup/globalTeardown (projeto `unit`).
 * Antes, só resultado POR TESTE entrava no e-mail: teardown que lança (sobrou lixo em prod) saía com
 * assunto verde. Modo DRY-RUN: o reporter imprime assunto + corpo em vez de enviar; capturamos o log.
 */
import { test, expect } from '@playwright/test';
import type { FullConfig, FullResult, Suite, TestError } from '@playwright/test/reporter';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import SendGridReporter from '../report/sendgridReporter';

const TEARDOWN_ERR =
  '[e2e-prod teardown] 2 pendência(s) em produção (registrados: jobPosting=1 worker=1 patient=1):\n' +
  '- worker bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb NÃO sumiu: releitura respondeu HTTP 200 (esperado 404)\n' +
  '- patient cccccccc-cccc-4ccc-8ccc-cccccccccccc is_test criado nesta execução e FORA do registro';

/** Roda uma "execução" sem testes e devolve tudo que o reporter imprimiu (dry-run). */
async function run(opts: { errors?: string[]; testStarted?: boolean; status: FullResult['status'] }): Promise<string> {
  const saved = { dry: process.env.MONITOR_EMAIL_DRYRUN, log: console.log };
  process.env.MONITOR_EMAIL_DRYRUN = '1';
  const out: string[] = [];
  console.log = (...a: unknown[]) => void out.push(a.join(' '));
  try {
    const r = new SendGridReporter();
    r.onBegin({ rootDir: mkdtempSync(join(tmpdir(), 'rep-')) } as FullConfig, {} as Suite);
    if (opts.testStarted) r.onTestBegin();
    for (const message of opts.errors ?? []) r.onError({ message } as TestError);
    await r.onEnd({ status: opts.status, startTime: new Date(), duration: 1000 });
  } finally {
    console.log = saved.log;
    if (saved.dry === undefined) delete process.env.MONITOR_EMAIL_DRYRUN;
    else process.env.MONITOR_EMAIL_DRYRUN = saved.dry;
  }
  return out.join('\n');
}

test.describe('sendgridReporter — erro global no e-mail', () => {
  test('globalTeardown que lança → LIMPEZA FALHOU no assunto e no topo do corpo, com a mensagem', async () => {
    const out = await run({ errors: [TEARDOWN_ERR], testStarted: true, status: 'failed' });
    expect(out).toMatch(/Assunto: 🔴 LIMPEZA FALHOU — Monitor Enlite prod/);
    expect(out.indexOf('!!! LIMPEZA FALHOU !!!')).toBeGreaterThan(-1);
    expect(out.indexOf('!!! LIMPEZA FALHOU !!!')).toBeLessThan(out.indexOf('Run:'));
    expect(out).toContain('worker bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb NÃO sumiu');
    expect(out).toContain('patient cccccccc-cccc-4ccc-8ccc-cccccccccccc is_test criado nesta execução');
  });

  test('globalSetup que lança (nenhum teste começou) → SETUP FALHOU', async () => {
    const out = await run({ errors: ['paciente não criado: HTTP 500'], status: 'failed' });
    expect(out).toMatch(/Assunto: 🔴 SETUP FALHOU — /);
    expect(out).toContain('!!! SETUP FALHOU !!!');
    expect(out).toContain('paciente não criado: HTTP 500');
  });

  test('status não-passed sem falha de teste nem erro global → assunto vermelho com o status', async () => {
    const out = await run({ status: 'interrupted' });
    expect(out).toMatch(/Assunto: 🔴 Monitor Enlite prod — execução interrupted/);
  });

  test('execução limpa continua ✅ e sem bloco de erro', async () => {
    const out = await run({ status: 'passed' });
    expect(out).toMatch(/Assunto: ✅ Monitor Enlite prod — 0\/0 OK/);
    expect(out).not.toContain('!!!');
  });

  test('PII: e-mail que aparecer na mensagem de erro global é removido antes de ir pro e-mail', async () => {
    const out = await run({ errors: [`${TEARDOWN_ERR}\n- contato pessoa.teste+e2e@gmail.com`], testStarted: true, status: 'failed' });
    expect(out).not.toContain('pessoa.teste');
    expect(out).toContain('[e-mail removido]');
  });
});
