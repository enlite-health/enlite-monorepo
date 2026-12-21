/**
 * regua-banco-helper.ts — o que os e2e de tela da régua (spec 123) leem e entregam no stack `regua123`.
 *
 * O Pub/Sub é só log em NODE_ENV=test: `entregarEventos` faz o push que ele faria (cada `domain_events` pendente vai para
 * `/api/internal/events/process`). O oráculo é o banco: `instancias` e `passos` leem `regua_instances`/`regua_steps`.
 * Importar `regua123-stack-env` ANTES deste arquivo no spec (os helpers de SQL leem o env no import).
 */
import { expect, type APIRequestContext } from '@playwright/test';
import { runSQL } from './patient-detail-a-helper';
import { scalar } from './abac-stack-helper';

export const API = (): string => process.env.E2E_BACKEND_URL ?? '';
const SECRET = process.env.INTERNAL_TOKEN_SECRET ?? 'test-secret-for-e2e-only';
const b64 = (o: unknown): string => Buffer.from(JSON.stringify(o)).toString('base64');
export const sql = (q: string): string => runSQL(q).split('\n')[0];
export const lines = (q: string): string[] => runSQL(q).split('\n').filter(Boolean);

/** Trava ANTES de qualquer SQL: o docker exec e o psql do host têm de cair no MESMO Postgres, e ele tem de ser o do stack. */
export function travaDoStack(): void {
  if (!API() || !process.env.E2E_PG_CONTAINER || !process.env.ABAC_TEST_DB_URL) {
    throw new Error('Defina E2E_PG_CONTAINER, E2E_BACKEND_URL e ABAC_TEST_DB_URL (ver regua123-stack-env.ts): os defaults apontam para outro banco.');
  }
  expect(scalar('SELECT current_database()')).toBe('enlite_e2e');
  const SYS = 'SELECT system_identifier FROM pg_control_system()';
  expect(scalar(SYS), 'docker exec e psql do host devem cair no mesmo Postgres').toBe(sql(SYS));
}

/** Entrega à API os `domain_events` pendentes do worker (o que o push do Pub/Sub faria). Devolve quantos entregou. */
export const entregarEventos = (request: APIRequestContext, workerId: string, evento: string): Promise<number> =>
  entregar(request, evento, `payload->>'workerId' = '${workerId}'`);

/** Idem, para o evento que é da VAGA e não do worker (`vacancy.closed`). */
export const entregarEventosDaVaga = (request: APIRequestContext, vacancyId: string, evento: string): Promise<number> =>
  entregar(request, evento, `payload->>'vacancyId' = '${vacancyId}'`);

async function entregar(request: APIRequestContext, evento: string, filtro: string): Promise<number> {
  const ids = lines(`SELECT id FROM domain_events WHERE status = 'pending' AND event = '${evento}' AND ${filtro} ORDER BY created_at`);
  for (const id of ids) {
    const res = await request.post(`${API()}/api/internal/events/process`, { headers: { 'X-Internal-Secret': SECRET }, data: { message: { data: b64({ eventId: id }) } } });
    expect([200, 204], `entrega de ${evento}`).toContain(res.status());
  }
  return ids.length;
}

/** Publica na rota interna o evento que o serviço de pré-screening publicaria (o chat não existe no stack `regua123`). */
export async function eventoPrescreening(
  request: APIRequestContext,
  e: { type: 'INITIATED' | 'COMPLETED' | 'WITHDRAWN'; sessionId: string; workerId: string; jobPostingId: string; source?: string },
): Promise<void> {
  const ev = {
    eventId: crypto.randomUUID(), type: e.type, sessionId: e.sessionId, workerId: e.workerId, jobPostingId: e.jobPostingId,
    verdict: null, score: null, source: e.source ?? 'worker', occurredAt: new Date().toISOString(),
  };
  const post = await request.post(`${API()}/api/internal/prescreening/events`, {
    headers: { 'X-Internal-Secret': SECRET }, data: { message: { data: b64(ev), messageId: '1' }, subscription: 'sub' },
  });
  expect(post.status(), `evento ${e.type} aceito`).toBe(200);
}

export const instancias = (workerId: string, regua: string): Array<{ id: string; fim: string }> =>
  lines(`SELECT id || '|' || coalesce(end_reason, 'ABERTA') FROM regua_instances WHERE worker_id = '${workerId}' AND regua = '${regua}' ORDER BY started_at`).map((l) => {
    const [id, fim] = l.split('|');
    return { id, fim };
  });

/** `CODIGO:MEIO:STATUS` de cada passo da instância, em ordem. */
export const passos = (instanceId: string): string[] =>
  lines(`SELECT step_code || ':' || medium || ':' || status FROM regua_steps WHERE instance_id = '${instanceId}' ORDER BY step_code, medium`);

export const contaInstancias = (workerId: string): number => Number(sql(`SELECT count(*) FROM regua_instances WHERE worker_id = '${workerId}'`));

/**
 * Concede país AR por grupo ao admin do Kanban no stack `regua123`. `ensureDefaultCountries` não roda aqui (o stack define
 * `ABAC_TEST_DB_URL`, que ele lê como "o spec declara o próprio escopo"), e sem país a tela da vaga responde 403
 * COUNTRY_SCOPE_REQUIRED. Devolve a limpeza (grupo e filiação; a linha em `users` é a do `loginAsKanbanAdmin`).
 */
export function concederPaisAoAdmin(admin: { uid: string; email: string }): () => void {
  const tenant = sql(`SELECT id FROM tenants ORDER BY created_at LIMIT 1`);
  runSQL(
    `INSERT INTO users (firebase_uid, email, display_name, role, is_active, account_type, status, tenant_id) ` +
      `VALUES ('${admin.uid}', '${admin.email}', 'E2E Regua Admin', 'admin', true, 'staff', 'ACTIVE', '${tenant}') ` +
      `ON CONFLICT (firebase_uid) DO UPDATE SET tenant_id = COALESCE(users.tenant_id, EXCLUDED.tenant_id)`,
  );
  const groupId = sql(
    `INSERT INTO iam.permission_groups (tenant_id, name, description) VALUES ('${tenant}', 'e2e-regua-pais-${Date.now().toString(36)}', 'e2e — nao mexer manual') RETURNING id`,
  );
  runSQL(`INSERT INTO iam.group_country_scopes (group_id, country, granted_by, reason) VALUES ('${groupId}', 'AR', '${admin.uid}', 'e2e setup')`);
  runSQL(`INSERT INTO iam.user_groups (user_id, group_id, tenant_id) VALUES ('${admin.uid}', '${groupId}', '${tenant}')`);
  return () => {
    runSQL(`DELETE FROM iam.permission_group_changes WHERE group_id = '${groupId}'`);
    runSQL(`DELETE FROM iam.user_groups WHERE group_id = '${groupId}'`);
    runSQL(`DELETE FROM iam.group_country_scopes WHERE group_id = '${groupId}'`);
    runSQL(`DELETE FROM iam.permission_groups WHERE id = '${groupId}'`);
  };
}
