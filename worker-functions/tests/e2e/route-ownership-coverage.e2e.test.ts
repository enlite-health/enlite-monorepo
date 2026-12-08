/**
 * DEC PR-2C (T207) — toda rota REGISTRADA no app de pé tem entrada em `architecture/ownership.json`.
 *
 * Rota nova sem dono quebra o CI: o dono nasce junto da rota (regenerar o JSON com `architecture/ownership/gerar-ownership.py`
 * ou, até lá, acrescentar a linha em `architecture/ownership/entradas/rotas-por-dono.md`). `index.ts` não é importável em
 * unit (efeito colateral na carga), então o oráculo é o inventário vivo, o mesmo de `route-class-inventory.e2e.test.ts`.
 * Zero rota percorrida é falha, não sucesso.
 */
import axios from 'axios';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import { findUnownedRoutes, type OwnershipRoute } from '../../src/shared/http/routeOwnership';

const API_URL = process.env.API_URL || 'http://localhost:8080';
const INTERNAL_SECRET = process.env.INTERNAL_TOKEN_SECRET || 'test-secret-for-e2e-only';

describe('routeOwnership — cobertura do ownership.json com a app de pé', () => {
  it('0 rotas registradas sem entrada no ownership.json (contagem percorrida > 0)', async () => {
    const res = await axios.get(`${API_URL}/.well-known/permissions/routes`, {
      headers: { 'X-Internal-Secret': INTERNAL_SECRET },
      validateStatus: () => true,
    });
    expect(res.status).toBe(200);
    const registered = (res.data.routes as Array<{ method: string; path: string }>).filter((r) => r.method !== 'USE');
    const doc = JSON.parse(readFileSync(resolve(__dirname, '../../../architecture/ownership.json'), 'utf8')) as { routes: OwnershipRoute[] };
    const unowned = findUnownedRoutes(registered, doc.routes);
    // eslint-disable-next-line no-console
    console.log(`[PR-2C] registradas=${registered.length} no_ownership=${doc.routes.length} sem_dono=${unowned.length}`);
    expect(registered.length).toBeGreaterThan(0);
    expect(unowned).toEqual([]);
  });
});
