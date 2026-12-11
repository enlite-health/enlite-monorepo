/**
 * workerApi.spec.ts — a exclusão da conta Firebase do worker de teste, com o Google SIMULADO
 * (projeto `unit`, stub de `fetch`). O que se prova: depois do accounts:delete o helper CONFERE
 * (accounts:lookup precisa dizer "não existe") e LANÇA se a conta ainda responder — sem engolir erro
 * e sem pôr corpo de resposta (e-mail/token) na mensagem.
 */
import { test, expect } from '@playwright/test';

const realFetch = globalThis.fetch;
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

/** Simula o Google: `delete` e `lookup` respondem o que o teste mandar; guarda a ordem das chamadas. */
function stubFirebase(delRes: () => Response, lookRes: () => Response): string[] {
  const calls: string[] = [];
  globalThis.fetch = (async (url: string | URL | Request) => {
    const op = String(url).match(/accounts:(\w+)\?/)?.[1] ?? '?';
    calls.push(op);
    return op === 'delete' ? delRes() : lookRes();
  }) as typeof fetch;
  return calls;
}

async function loadDelete() {
  process.env.PROD_BASE_URL = 'http://stub';
  process.env.PROD_API_URL = 'http://stub';
  process.env.FIREBASE_API_KEY = 'stub-key';
  return (await import('./workerApi')).deleteWorkerAuthAccount;
}

test.afterEach(() => {
  globalThis.fetch = realFetch;
});

test.describe('deleteWorkerAuthAccount', () => {
  test('apaga e CONFERE: delete 200 + lookup 400 USER_NOT_FOUND → ok, nesta ordem', async () => {
    const del = await loadDelete();
    const calls = stubFirebase(() => json(200, {}), () => json(400, { error: { message: 'USER_NOT_FOUND' } }));
    await del('tok');
    expect(calls).toEqual(['delete', 'lookup']);
  });

  test('accounts:delete recusado → LANÇA com o status', async () => {
    const del = await loadDelete();
    stubFirebase(() => json(400, { error: { message: 'CREDENTIAL_TOO_OLD_LOGIN_AGAIN' } }), () => json(200, {}));
    await expect(del('tok')).rejects.toThrow(/accounts:delete falhou: HTTP 400/);
  });

  test('conta AINDA existe (lookup 200 depois do delete) → LANÇA "NÃO sumiu"', async () => {
    const del = await loadDelete();
    stubFirebase(() => json(200, {}), () => json(200, { users: [{ localId: 'x' }] }));
    await expect(del('tok')).rejects.toThrow(/NÃO sumiu: accounts:lookup respondeu HTTP 200/);
  });

  test('lookup com erro que NÃO é "não existe" (ex.: 500, TOKEN_EXPIRED) → LANÇA; não prova ausência', async () => {
    const del = await loadDelete();
    stubFirebase(() => json(200, {}), () => json(500, {}));
    await expect(del('tok')).rejects.toThrow(/NÃO sumiu: accounts:lookup respondeu HTTP 500/);
    stubFirebase(() => json(200, {}), () => json(400, { error: { message: 'TOKEN_EXPIRED' } }));
    await expect(del('tok')).rejects.toThrow(/NÃO sumiu: accounts:lookup respondeu HTTP 400/);
  });

  test('a mensagem de erro não carrega o corpo da resposta (poderia ecoar e-mail/token)', async () => {
    const del = await loadDelete();
    stubFirebase(() => json(200, {}), () => json(200, { users: [{ email: 'pessoa@exemplo.com' }] }));
    const err = await del('tok').then(() => null, (e: Error) => e);
    expect(err?.message).not.toContain('pessoa@exemplo.com');
    expect(err?.message).not.toContain('tok');
  });
});
