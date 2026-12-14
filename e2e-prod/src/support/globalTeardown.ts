/**
 * globalTeardown — roda quando TODOS os testes acabaram. Apaga por id o que o ledger
 * registrou, prova que sumiu e LANÇA se sobrar algo (execução vermelha). Ver teardown.ts.
 * Não há try/catch aqui de propósito: falha de limpeza é falha da execução.
 */
import { teardownOrThrow } from './teardown';

export default async function globalTeardown(): Promise<void> {
  const dir = process.env.E2E_LEDGER_DIR;
  if (!dir) return; // globalSetup não abriu ledger (sem credenciais admin ou E2E_LEDGER=off): nada foi criado
  const { newAdminApiContext } = await import('./adminApi'); // tardio: ver globalSetup
  const ctx = await newAdminApiContext();
  try {
    await teardownOrThrow(ctx, dir, Number(process.env.E2E_RUN_STARTED_AT));
  } finally {
    await ctx.dispose();
  }
}
