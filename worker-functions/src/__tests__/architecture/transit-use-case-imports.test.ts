/**
 * Spec 077 (PR-INF-18, ensaio B): o use case do "Cómo llegar" é só portas + domínio. Este teste MORRE se o arquivo voltar a
 * importar `pg`, `@shared/database/*` ou qualquer `/infrastructure/` (adapter concreto ou infra de outro módulo). Escopo: SÓ
 * este arquivo (generalizar para o repo é LISTA). Molde: `no-x-auth-uid.test.ts` (leitura do fonte + regex, com controle).
 */
import * as fs from 'fs';
import * as path from 'path';

const ALVO = path.resolve(__dirname, '../../modules/matching/application/GetWorkerTransitToPatientUseCase.ts');
const PROIBIDO = /from\s+'(?:pg|@shared\/database\/[^']*|[^']*\/infrastructure\/[^']*)'/;

describe('arquitetura: GetWorkerTransitToPatientUseCase só depende de portas e domínio', () => {
  it('T-F4-04 o regex acusa os 3 imports proibidos (controle positivo) e o arquivo existe', () => {
    for (const linha of ["import type { PoolClient } from 'pg';", "import { withActorContext } from '@shared/database/actorContext';", "import { X } from '../infrastructure/GoogleTransitDirections';", "import { readWorkerWindow } from '@modules/case/infrastructure/WorkerItineraryReader';"]) {
      expect(PROIBIDO.test(linha)).toBe(true);
    }
    expect(PROIBIDO.test("import type { TransitPort } from './ports/WorkerTransitPorts';")).toBe(false);
    expect(fs.readFileSync(ALVO, 'utf8').length).toBeGreaterThan(0);
  });

  it('T-F4-04 o use case não importa pg, @shared/database nem /infrastructure/', () => {
    const imports = fs.readFileSync(ALVO, 'utf8').split('\n').filter((l) => /^\s*import\b/.test(l));
    expect(imports.length).toBeGreaterThan(0);
    expect(imports.filter((l) => PROIBIDO.test(l))).toEqual([]);
  });
});
