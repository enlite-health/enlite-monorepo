/**
 * globalSetup — abre o ledger da execução e cria o paciente is_test que ancora as vagas.
 * Sem credenciais de admin (execução local só de smoke/unit) ou com `E2E_LEDGER=off`, não faz nada:
 * os testes que escrevem em prod já se auto-pulam sem essas credenciais.
 */
import { resolve } from 'node:path';
import { openLedger } from './ledger';
import { createTestPatient } from './testPatient';

export default async function globalSetup(): Promise<void> {
  if (process.env.E2E_LEDGER === 'off') return;
  const hasAdmin = !!process.env.E2E_ADMIN_EMAIL && !!process.env.FIREBASE_API_KEY;
  if (!hasAdmin) return;

  process.env.E2E_RUN_STARTED_AT = String(Date.now());
  openLedger(resolve(process.cwd(), 'test-results'));
  // import tardio: adminApi → env.ts exige PROD_BASE_URL no import; unit/coverage-gate rodam sem ela.
  const { newAdminApiContext } = await import('./adminApi');
  const ctx = await newAdminApiContext();
  try {
    const { id } = await createTestPatient(ctx);
    console.log(`[e2e-prod setup] paciente is_test da execução: ${id}`);
  } finally {
    await ctx.dispose();
  }
}
