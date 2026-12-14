/**
 * Card #42a (D944) — piloto do Parallel Run: carrega o ownership.json REAL e trava QUAIS rotas estão em parallelRun.
 * Morre se alguém marcar outra rota (ou desmarcar uma das 5) sem mexer aqui.
 */
import { copyFileSync, mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join, resolve } from 'path';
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

  it('o arquivo copiado para a imagem de stage (ROUTE_OWNERSHIP_FILE) carrega as mesmas 5 rotas parallelRun', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ownership-'));
    const copia = join(dir, 'ownership.json');
    copyFileSync(resolve(__dirname, '../../../../../architecture/ownership.json'), copia);
    const antes = process.env.ROUTE_OWNERSHIP_FILE;
    process.env.ROUTE_OWNERSHIP_FILE = copia;
    try {
      const warn = jest.fn();
      const doCaminhoDoEnv = loadRouteOwnership(undefined, warn).filter((r) => r.parallelRun === 'patient-service');
      expect(warn).not.toHaveBeenCalled();
      expect(doCaminhoDoEnv.map((r) => `${r.method} ${r.path}`).sort()).toEqual([...PILOTO].sort());
    } finally {
      if (antes === undefined) delete process.env.ROUTE_OWNERSHIP_FILE; else process.env.ROUTE_OWNERSHIP_FILE = antes;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('arquivo ausente (caso de prd) vira [] + aviso, sem lançar', () => {
    const warn = jest.fn();
    expect(loadRouteOwnership('/nao/existe/ownership.json', warn)).toEqual([]);
    expect(warn).toHaveBeenCalledWith({ event: 'route_ownership_arquivo_invalido', reason: 'ausente' });
  });

  it('nenhuma rota do piloto foi extraída (monólito segue servindo)', () => {
    expect(marcadas.filter((r) => r.servedBy && r.servedBy !== 'monolith')).toEqual([]);
  });

  it('a tabela de normalização é válida (vazia no piloto: nenhuma das 5 rotas tem campo volátil gerado)', () => {
    expect(() => validateNormalization(NORMALIZATION)).not.toThrow();
    expect(Object.keys(NORMALIZATION)).toEqual([]);
  });
});
