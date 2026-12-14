/**
 * ledger-guard.spec.ts — trava estática: nenhum spec de `regression/` cria recurso em prod
 * por fora do helper (o que escaparia do ledger) nem chama a faxina GLOBAL do backend.
 * (Se algo escapar mesmo assim, a rede de segurança do teardown acusa na execução.)
 */
import { test, expect } from '@playwright/test';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const REGRESSION_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'regression');
const specs = readdirSync(REGRESSION_DIR).filter((f) => f.endsWith('.regression.ts'));

// criação por fora do helper: POST direto numa rota que cria recurso rastreado
const RAW_CREATE = [/\.post\(\s*['"`]\/api\/admin\/vacancies['"`]/, /\.post\(\s*['"`]\/api\/workers\/init['"`]/, /\.post\(\s*['"`]\/api\/public\/v1\/leads['"`]/];
// qualquer chamada ao cleanup que não leve `ids` é a faxina global
const CLEANUP_CALL = /test-fixtures\/cleanup['"`]\s*,\s*\{([^}]*\{[^}]*\}[^}]*|[^}]*)\}/g;

test.describe('ledger-guard', () => {
  test('há specs de regression para vigiar', () => {
    expect(specs.length).toBeGreaterThan(5);
  });

  for (const file of specs) {
    const src = readFileSync(join(REGRESSION_DIR, file), 'utf8');

    test(`${file}: toda criação passa por trackedCreate`, () => {
      for (const re of RAW_CREATE) expect(src, `${file} cria por fora do helper (${re})`).not.toMatch(re);
    });

    test(`${file}: nunca chama a faxina global (cleanup sem ids)`, () => {
      for (const m of src.matchAll(CLEANUP_CALL)) {
        expect(m[0], `${file}: chamada ao cleanup sem { ids }`).toContain('ids:');
      }
    });
  }
});
