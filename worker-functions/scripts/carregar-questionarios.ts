/**
 * carregar-questionarios.ts — carga em massa das perguntas das vagas publicadas no prescreening-service (spec 120 §9.2).
 * Usa o MESMO use case da carga unitária (trava + PUT + recibo na mesma transação). Candidatas = vaga publicada, viva,
 * com pergunta e SEM recibo. Concorrência 1 (uma vaga por vez). Saída: só ids e contagens — nunca texto de pergunta.
 *
 *   ts-node -r tsconfig-paths/register scripts/carregar-questionarios.ts            # DRY-RUN (padrão): só conta
 *   ts-node -r tsconfig-paths/register scripts/carregar-questionarios.ts --apply    # carrega (escreve no serviço e no recibo)
 */
import { Pool } from 'pg';
import { buildLoadJobPostingQuestionnaireUseCase } from '../src/modules/matching/infrastructure/prescreeningQuestionnaireLoading';
import type { LoadJobPostingQuestionnaireUseCase } from '../src/modules/matching/application/prescreening/LoadJobPostingQuestionnaireUseCase';

export interface CarregarDeps {
  db: Pick<Pool, 'query'>;
  /** Só é chamada fora do dry-run (o dry-run nem monta o cliente do serviço). */
  useCase: () => Pick<LoadJobPostingQuestionnaireUseCase, 'execute'>;
  log: (line: string) => void;
}

const CANDIDATAS = `
  SELECT jp.id FROM job_postings jp
  WHERE jp.is_draft = false AND jp.deleted_at IS NULL
    AND EXISTS (SELECT 1 FROM job_posting_prescreening_questions q WHERE q.job_posting_id = jp.id)
    AND NOT EXISTS (SELECT 1 FROM prescreening_questionnaire_load l WHERE l.job_posting_id = jp.id)
  ORDER BY jp.id`;

/** Devolve o exit code: 0 sem falha, 1 com falha ou argumento desconhecido. */
export async function runCarregarQuestionarios(argv: string[], deps: CarregarDeps): Promise<number> {
  const unknown = argv.filter((a) => a !== '--apply' && a !== '--dry-run');
  if (unknown.length > 0) { deps.log(`ERRO: argumento desconhecido (${unknown.length})`); return 1; }
  const dryRun = !argv.includes('--apply') || argv.includes('--dry-run');
  const ids = (await deps.db.query<{ id: string }>(CANDIDATAS)).rows.map((r) => r.id);
  if (dryRun) {
    ids.forEach((id) => deps.log(`candidata ${id}`));
    deps.log(`DRY-RUN candidatas=${ids.length} ok=0 falha=0`);
    return 0;
  }
  const useCase = deps.useCase();
  let ok = 0;
  let falha = 0;
  for (const id of ids) {
    try {
      await useCase.execute(id);
      ok += 1;
      deps.log(`ok ${id}`);
    } catch (err) {
      falha += 1;
      deps.log(`falha ${id} ${err instanceof Error ? err.constructor.name : 'unknown'}`); // só o NOME da classe (as do use case não setam .name); a mensagem pode carregar campo de pergunta
    }
  }
  deps.log(`APPLY candidatas=${ids.length} ok=${ok} falha=${falha}`);
  return falha > 0 ? 1 : 0;
}

if (require.main === module) {
  const db = new Pool({ max: 1 });
  runCarregarQuestionarios(process.argv.slice(2), {
    db,
    useCase: () => buildLoadJobPostingQuestionnaireUseCase(db),
    log: (line) => console.log(line),
  }).then(
    async (code) => { await db.end(); process.exit(code); },
    (err) => { console.error(`ERRO: ${(err as Error).name}`); process.exit(1); },
  );
}
