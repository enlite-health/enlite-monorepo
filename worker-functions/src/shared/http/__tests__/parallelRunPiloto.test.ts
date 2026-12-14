/**
 * Card #42a (D944) — piloto do Parallel Run: carrega o ownership.json REAL e trava QUAIS rotas estão em parallelRun.
 * Morre se alguém marcar outra rota (ou desmarcar uma das 5) sem mexer aqui.
 */
import { loadRouteOwnership } from '../routeOwnership';
import { NORMALIZATION, validateNormalization } from '../parallelRunNormalization';

const PILOTO = [
  'GET /api/admin/therapeutic-catalogs/service-exit-reasons',
  'GET /api/admin/therapeutic-catalogs/service-exit-reasons/options',
  'GET /api/admin/therapeutic-catalogs/service-shift-templates',
  'GET /api/admin/therapeutic-catalogs/service-shift-templates/options',
  'GET /api/admin/patient-chat-roles',
];

describe('piloto D944 — rotas em parallelRun no ownership.json real', () => {
  const rotas = loadRouteOwnership(undefined, jest.fn());
  const marcadas = rotas.filter((r) => r.parallelRun !== undefined);

  it('exatamente as 5 rotas do piloto resolvem para parallelRun=patient-service', () => {
    expect(marcadas.map((r) => `${r.method} ${r.path}`).sort()).toEqual([...PILOTO].sort());
    expect(marcadas.every((r) => r.parallelRun === 'patient-service')).toBe(true);
  });

  it('nenhuma rota do piloto foi extraída (monólito segue servindo)', () => {
    expect(marcadas.filter((r) => r.servedBy && r.servedBy !== 'monolith')).toEqual([]);
  });

  it('a tabela de normalização é válida (vazia no piloto: nenhuma das 5 rotas tem campo volátil gerado)', () => {
    expect(() => validateNormalization(NORMALIZATION)).not.toThrow();
    expect(Object.keys(NORMALIZATION)).toEqual([]);
  });
});
