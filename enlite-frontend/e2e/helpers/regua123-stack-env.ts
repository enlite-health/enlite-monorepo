/**
 * Defaults do stack isolado `regua123` (spec 123, SUP-33/34) para os e2e da régua que rodam sem env.
 * Importar PRIMEIRO no spec: os helpers leem `E2E_PG_CONTAINER`/`ABAC_TEST_DB_URL` no import.
 *
 * Só vale quando as TRÊS variáveis estão vazias (all-or-nothing): quem exporta qualquer uma delas (CI, outro stack) manda e nada é misturado.
 * Os defaults NUNCA são os do helper (`enlite-postgres`, 5439 = proxy do PRD). `[::1]:5434` é o IPv6 do container `regua123-postgres`
 * (127.0.0.1:5434 é um proxy do STG). O spec ainda confere `current_database() = enlite_e2e` e o mesmo `system_identifier` antes de qualquer escrita.
 */
const VARS = ['E2E_PG_CONTAINER', 'E2E_BACKEND_URL', 'ABAC_TEST_DB_URL'] as const;

if (VARS.every((v) => !process.env[v])) {
  process.env.E2E_PG_CONTAINER = 'regua123-postgres';
  process.env.E2E_BACKEND_URL = 'http://localhost:8089';
  process.env.ABAC_TEST_DB_URL = 'postgresql://enlite_admin:enlite_password@[::1]:5434/enlite_e2e';
}
