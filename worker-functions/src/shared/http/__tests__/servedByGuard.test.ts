/**
 * T285 — trava `servedBy`: rota extraída sem teste de caracterização que a cite = vermelho.
 * Os dois lados: o caso que passa e o que MORRE (sem o filtro `isExtracted` ou sem a chave, um dos dois muda).
 */
import { readFileSync } from 'fs';
import { resolve } from 'path';
import { rotasCaracterizadas, rotasExtraidasSemCaracterizacao } from '../servedByGuard';
import type { OwnershipRoute } from '../routeOwnership';

const CABECALHO = ` *   501 GET  /v1/workers/:workerId/device              (serviço a serviço)
 *   384 POST /api/admin/workers/:workerId/device/revoke  (staff).
 *   const url = \`/api/admin/ai-prompts/\${slug}/undo\`;`;

const rota = (method: string, path: string, servedBy?: string): OwnershipRoute => ({ method, path, owner: 'auth', servedBy });

describe('servedByGuard', () => {
  it('lê METHOD /path do cabeçalho (espaços extras, ponto final, caixa) e ignora URL sem método', () => {
    const k = rotasCaracterizadas([CABECALHO]);
    expect(k.has('GET /v1/workers/:workerid/device')).toBe(true);
    expect(k.has('POST /api/admin/workers/:workerid/device/revoke')).toBe(true);
    expect(k.size).toBe(2);
  });

  it('tudo no monólito (servedBy ausente ou "monolith"): verde, mesmo sem nenhum teste', () => {
    expect(rotasExtraidasSemCaracterizacao([rota('GET', '/a'), rota('GET', '/b', 'monolith')], [])).toEqual([]);
  });

  it('rota extraída e citada no teste: verde', () => {
    expect(rotasExtraidasSemCaracterizacao([rota('get', '/v1/workers/:workerId/device', 'auth-service')], [CABECALHO])).toEqual([]);
  });

  it('rota extraída sem teste: nomeia método, path e alvo (morre se o guard não filtrar por servedBy)', () => {
    const sem = rotasExtraidasSemCaracterizacao(
      [rota('GET', '/v1/workers/:workerId/device', 'auth-service'), rota('POST', '/v1/workers/:workerId/device', 'auth-service'), rota('GET', '/x')],
      [CABECALHO],
    );
    expect(sem).toEqual(['POST /v1/workers/:workerId/device (servedBy: auth-service)']);
  });

  it('método diferente não cobre: GET citado não cobre DELETE do mesmo path', () => {
    expect(rotasExtraidasSemCaracterizacao([rota('DELETE', '/v1/workers/:workerId/device', 'auth-service')], [CABECALHO])).toHaveLength(1);
  });

  it('estado real do repo: o ownership.json de hoje tem 11 rotas extraídas (todas patient-service); sem nenhum teste o guard acusa as 11 (o arquivo foi lido)', () => {
    const doc = JSON.parse(readFileSync(resolve(__dirname, '../../../../../architecture/ownership.json'), 'utf8')) as { routes: OwnershipRoute[] };
    expect(doc.routes.length).toBeGreaterThan(0);
    const sem = rotasExtraidasSemCaracterizacao(doc.routes, []);
    expect(sem).toHaveLength(11);
    expect(sem.every((r) => r.endsWith('(servedBy: patient-service)'))).toBe(true);
  });
});
