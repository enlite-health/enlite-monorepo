/**
 * scripts/guard-servedby.ts — trava T285 do CI (job `servedby-guard` do pr-gate.yml).
 *
 *   cd worker-functions && npx ts-node -r tsconfig-paths/register scripts/guard-servedby.ts [--ownership <arquivo>] [--testes <pasta>]
 *
 * Saída: `rotas=N extraidas=M testes=K sem_caracterizacao=X` e, por rota sem teste, `SEM CARACTERIZACAO <METHOD> <path> (servedBy: <alvo>)`.
 * rc 0 = nenhuma; rc 1 = ≥ 1; rc 2 = não conseguiu medir (ownership vazio/ilegível ou 0 testes): falha, nunca sucesso.
 * Só leitura de arquivo local; nenhuma rede, nenhum banco.
 */
import { readdirSync, readFileSync } from 'fs';
import { join, resolve } from 'path';
import { isExtracted, loadRouteOwnership } from '../src/shared/http/routeOwnership';
import { rotasExtraidasSemCaracterizacao } from '../src/shared/http/servedByGuard';
import { argValue } from './lib/cliArgs';

const ownership = resolve(argValue('--ownership') ?? join(__dirname, '../../architecture/ownership.json'));
const pasta = resolve(argValue('--testes') ?? join(__dirname, '../tests/e2e'));

const routes = loadRouteOwnership(ownership);
const arquivos = readdirSync(pasta).filter((f) => /^caracterizacao-.*\.e2e\.test\.ts$/.test(f));
const sem = rotasExtraidasSemCaracterizacao(routes, arquivos.map((f) => readFileSync(join(pasta, f), 'utf8')));

console.log(`rotas=${routes.length} extraidas=${routes.filter(isExtracted).length} testes=${arquivos.length} sem_caracterizacao=${sem.length}`);
sem.forEach((r) => console.log(`SEM CARACTERIZACAO ${r}`));
process.exit(routes.length === 0 || arquivos.length === 0 ? 2 : sem.length > 0 ? 1 : 0);
