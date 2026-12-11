/**
 * ledger.ts — REGISTRO por execução de tudo que o e2e-prod cria em produção.
 *
 * Regra (Gabriel): o que a suíte cria é apagado SEMPRE. Cada ponto de criação grava
 * `{ kind, id }` aqui; quando TODOS os testes acabam, o globalTeardown lê o registro,
 * apaga por id, relê e fica VERMELHO se sobrar algo (ver `teardown.ts`).
 *
 * Concorrência: vários workers do Playwright escrevem ao mesmo tempo. Um ARQUIVO POR
 * REGISTRO, criado com flag `wx` (falha se existir) — não há append compartilhado, então
 * não há entrelaçamento nem lock. O diretório é da execução (`E2E_LEDGER_DIR`, criado no
 * globalSetup e herdado pelos workers via env).
 *
 * Só ids e tipos — nunca nome, e-mail ou qualquer dado de pessoa.
 */
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';

export type LedgerKind = 'jobPosting' | 'worker' | 'patient';

export interface LedgerEntry {
  kind: LedgerKind;
  id: string;
}

const KINDS: readonly LedgerKind[] = ['jobPosting', 'worker', 'patient'];
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Cria o diretório da execução e o expõe por env (workers herdam). Chamado no globalSetup. */
export function openLedger(baseDir: string): string {
  const dir = join(baseDir, `ledger-${Date.now()}-${randomUUID().slice(0, 8)}`);
  mkdirSync(dir, { recursive: true });
  process.env.E2E_LEDGER_DIR = dir;
  return dir;
}

function ledgerDir(): string {
  const dir = process.env.E2E_LEDGER_DIR;
  if (!dir) {
    // Falha ALTA: criar recurso em prod sem registro é exatamente o furo que isto fecha.
    throw new Error(
      '[ledger] E2E_LEDGER_DIR ausente — o globalSetup não rodou (ou E2E_LEDGER=off). ' +
        'Recurso criado agora ficaria sem registro e sem apagamento.',
    );
  }
  return dir;
}

/** Registra um recurso criado. Lança se o id não for UUID (registrar lixo esconderia o recurso real). */
export function recordCreated(kind: LedgerKind, id: unknown): string {
  if (typeof id !== 'string' || !UUID_RE.test(id)) {
    throw new Error(`[ledger] id de ${kind} não é UUID — resposta de criação inesperada; nada foi registrado.`);
  }
  writeFileSync(join(ledgerDir(), `${kind}-${randomUUID()}.json`), JSON.stringify({ kind, id }), { flag: 'wx' });
  return id;
}

/** Lê o registro (dedupe por kind+id). Arquivo ilegível/estranho LANÇA — registro corrompido não pode virar "nada a apagar". */
export function readLedger(dir: string): LedgerEntry[] {
  const seen = new Map<string, LedgerEntry>();
  for (const file of readdirSync(dir)) {
    if (!file.endsWith('.json')) continue;
    const e = JSON.parse(readFileSync(join(dir, file), 'utf8')) as LedgerEntry;
    if (!KINDS.includes(e.kind) || !UUID_RE.test(e.id)) throw new Error(`[ledger] registro inválido em ${file}`);
    seen.set(`${e.kind}:${e.id}`, { kind: e.kind, id: e.id });
  }
  return [...seen.values()];
}

export const idsOf = (entries: LedgerEntry[], kind: LedgerKind): string[] =>
  entries.filter((e) => e.kind === kind).map((e) => e.id);
