/**
 * trackedCreate.ts — ÚNICA porta para o teste criar recurso em produção.
 *
 * Cada função faz o POST de sempre, devolve o APIResponse intacto (o teste continua
 * assertando status/corpo) e, se a criação deu 2xx, grava o id no ledger ANTES de o
 * teste fazer qualquer outra coisa. Teste que cria por fora destas funções é pego
 * pela rede de segurança do teardown (vaga/worker is_test nascido na execução e fora do registro).
 */
import type { APIRequestContext, APIResponse } from '@playwright/test';
import { recordCreated, type LedgerKind } from './ledger';

async function track(res: APIResponse, kind: LedgerKind, pick: (body: any) => unknown): Promise<APIResponse> {
  if (res.ok()) recordCreated(kind, pick(await res.json()));
  return res;
}

type PostOptions = Parameters<APIRequestContext['post']>[1];

/** POST /api/admin/vacancies */
export async function createVacancy(ctx: APIRequestContext, data: unknown): Promise<APIResponse> {
  return track(await ctx.post('/api/admin/vacancies', { data } as PostOptions), 'jobPosting', (b) => b?.data?.id);
}

/** POST /api/workers/init (ctx = contexto do WORKER). */
export async function initWorker(workerCtx: APIRequestContext, data: unknown): Promise<APIResponse> {
  return track(await workerCtx.post('/api/workers/init', { data } as PostOptions), 'worker', (b) => b?.data?.worker?.id);
}

/** POST /api/public/v1/leads — nasce um PACIENTE; o teste marca is_test logo em seguida. */
export async function createPatientLead(ctx: APIRequestContext, data: unknown): Promise<APIResponse> {
  return track(await ctx.post('/api/public/v1/leads', { data } as PostOptions), 'patient', (b) => b?.data?.id);
}
