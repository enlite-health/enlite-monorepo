/**
 * Card #42a (D944, S42.dev.6) — piloto: carrega o ownership.json REAL e trava QUAIS rotas estão extraídas (`servedBy`).
 * As 5 GET do piloto passaram de `parallelRun` a `servedBy` (que vence) e ganharam 6 rotas de escrita: 11 no total.
 * Morre se alguém marcar outra rota (ou desmarcar uma das 11) sem mexer aqui. `parallelRun` não resta em nenhuma rota.
 */
import { copyFileSync, mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join, resolve } from 'path';
import { isExtracted, loadRouteOwnership } from '../routeOwnership';
import { NORMALIZATION, validateNormalization } from '../parallelRunNormalization';

const PILOTO = [
  'GET /api/admin/therapeutic-catalogs/service-exit-reasons',
  'GET /api/admin/therapeutic-catalogs/service-exit-reasons/options',
  'GET /api/admin/therapeutic-catalogs/service-shift-templates',
  'GET /api/admin/therapeutic-catalogs/service-shift-templates/options',
  'GET /api/admin/patient-chat-roles',
];
const ESCRITAS = [
  'POST /api/admin/patient-chat-roles',
  'DELETE /api/admin/patient-chat-roles/:code',
  'POST /api/admin/therapeutic-catalogs/service-exit-reasons',
  'PATCH /api/admin/therapeutic-catalogs/service-exit-reasons/:itemId',
  'POST /api/admin/therapeutic-catalogs/service-shift-templates',
  'PATCH /api/admin/therapeutic-catalogs/service-shift-templates/:itemId',
];
const EXTRAIDAS = [...PILOTO, ...ESCRITAS];

describe('piloto D944 — rotas servedBy no ownership.json real', () => {
  const rotas = loadRouteOwnership(undefined, jest.fn());
  const extraidas = rotas.filter(isExtracted);

  it('exatamente as 11 rotas (5 GET do piloto + 6 escritas) resolvem para servedBy=patient-service', () => {
    expect(extraidas.map((r) => `${r.method} ${r.path}`).sort()).toEqual([...EXTRAIDAS].sort());
    expect(extraidas.every((r) => r.servedBy === 'patient-service')).toBe(true);
  });

  it('nenhuma rota ficou em parallelRun (as 5 GET passaram a servedBy, que vence)', () => {
    expect(rotas.filter((r) => r.parallelRun !== undefined)).toEqual([]);
  });

  it('o arquivo copiado para a imagem de stage (ROUTE_OWNERSHIP_FILE) carrega as mesmas 11 rotas extraídas', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ownership-'));
    const copia = join(dir, 'ownership.json');
    copyFileSync(resolve(__dirname, '../../../../../architecture/ownership.json'), copia);
    const antes = process.env.ROUTE_OWNERSHIP_FILE;
    process.env.ROUTE_OWNERSHIP_FILE = copia;
    try {
      const warn = jest.fn();
      const doCaminhoDoEnv = loadRouteOwnership(undefined, warn).filter(isExtracted);
      expect(warn).not.toHaveBeenCalled();
      expect(doCaminhoDoEnv.map((r) => `${r.method} ${r.path}`).sort()).toEqual([...EXTRAIDAS].sort());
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

  it('PATCH /patient-chat-roles/:code, fora das 11, segue no monólito', () => {
    const patch = rotas.find((r) => r.method === 'PATCH' && r.path === '/api/admin/patient-chat-roles/:code');
    expect(patch).toBeDefined();
    expect(isExtracted(patch!)).toBe(false);
  });

  it('a tabela de normalização é válida (vazia: o Parallel Run não tem mais rota ativa)', () => {
    expect(() => validateNormalization(NORMALIZATION)).not.toThrow();
    expect(Object.keys(NORMALIZATION)).toEqual([]);
  });
});
