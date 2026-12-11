/**
 * testPatient.ts — o paciente is_test DA EXECUÇÃO, criado no globalSetup.
 *
 * As vagas dos testes se ancoram aqui, nunca no "paciente mais recente" de produção
 * (que era um paciente REAL e acumulava ~10 vagas de teste por noite na ficha dele).
 * Nasce pelo caminho público real (lead) e é marcado is_test IMEDIATAMENTE — mesma ordem
 * crítica da patient-journey (o gate anti-WhatsApp lê a flag). Entra no ledger no ato da
 * criação; o globalTeardown o apaga e prova.
 */
import type { APIRequestContext } from '@playwright/test';
import { createPatientLead } from './trackedCreate';

export interface TestPatient {
  id: string;
  caseNumber: number | null;
}

const ENV_ID = 'E2E_TEST_PATIENT_ID';
const ENV_CASE = 'E2E_TEST_PATIENT_CASE_NUMBER';

export async function createTestPatient(adminCtx: APIRequestContext): Promise<TestPatient> {
  const stamp = Date.now();
  const leadRes = await createPatientLead(adminCtx, {
    serviceType: 'cuidadores',
    requesterType: 'patient',
    email: `e2e-ledger-${stamp}@enlite.import`,
    phone: `+54911${String(stamp).slice(-8)}`,
    name: `E2E Ledger ${stamp}`,
    country: 'AR',
    consent: true,
  });
  if (leadRes.status() !== 201) throw new Error(`[testPatient] POST /api/public/v1/leads respondeu HTTP ${leadRes.status()} (esperado 201)`);
  const id = ((await leadRes.json()) as { data: { id: string } }).data.id;

  const flagRes = await adminCtx.patch(`/api/admin/patients/${id}/test-flag`, { data: { isTest: true } });
  if (flagRes.status() !== 200) {
    // O paciente já está no ledger: o teardown o procura e, se não for is_test, acusa por id.
    throw new Error(`[testPatient] PATCH test-flag do paciente ${id} respondeu HTTP ${flagRes.status()} (esperado 200)`);
  }

  const detail = await adminCtx.get(`/api/admin/patients/${id}`);
  if (detail.status() !== 200) throw new Error(`[testPatient] GET do paciente ${id} respondeu HTTP ${detail.status()}`);
  const caseNumber = ((await detail.json()) as { data: { caseNumber?: number | null } }).data.caseNumber ?? null;

  process.env[ENV_ID] = id;
  process.env[ENV_CASE] = caseNumber === null ? '' : String(caseNumber);
  return { id, caseNumber };
}

/** O paciente is_test da execução (o teste lê do env que o globalSetup deixou). Falha ALTA se faltar. */
export function getTestPatient(): TestPatient {
  const id = process.env[ENV_ID];
  if (!id) throw new Error('[testPatient] E2E_TEST_PATIENT_ID ausente — o globalSetup não criou o paciente is_test da execução.');
  const c = process.env[ENV_CASE];
  return { id, caseNumber: c ? Number(c) : null };
}
