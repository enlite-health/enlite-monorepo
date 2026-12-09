/**
 * regen-talentum-description-sem-patologia.ts — PHI PR-A, T213 (DS-5 item 5, DF-4).
 *
 * Data-fix: vagas cuja `job_postings.talentum_description` ainda cita "Patologías" (texto derivado do
 * diagnóstico do paciente, gerado antes do PR-A) são regeneradas SEM patologia e reenviadas ao Talentum.
 *
 * - `--dry-run` é o PADRÃO: só lê (SELECT + GET no Talentum para checar a posse); 0 escrita e 0 chamada ao Gemini.
 * - `--apply` escreve: gera a descrição nova, PUT no Talentum e DEPOIS grava local (mesma ordem do
 *   UpdateTalentumDescriptionUseCase: se o Talentum falha, o banco não diverge do que está no ar).
 * - Só projeto NOSSO: `myRole === 'OWNER'` (mesmo critério do SyncTalentumVacanciesUseCase, T7.0); projeto de
 *   outra conta (VIEWER, ou 403 → `isOtherAccountError`) fica `skipped` e nada é escrito nele.
 * - Saída: UMA linha JSON por vaga, SÓ `{job_posting_id, status}`. Nunca descrição, título, nome ou erro
 *   (a descrição deriva de texto clínico; mensagem de erro de fornecedor pode ecoar o corpo).
 *
 * Quem roda em prd é o Gabriel (T214b, ato de prd P-3), nunca o agente.
 *
 * Uso:
 *   GCP_PROJECT_ID=enlite-prd ts-node -r tsconfig-paths/register scripts/regen-talentum-description-sem-patologia.ts            # dry-run
 *   GCP_PROJECT_ID=enlite-prd ts-node -r tsconfig-paths/register scripts/regen-talentum-description-sem-patologia.ts --apply
 */
import type { ITalentumApiClient } from '../src/modules/integration/domain/ITalentumApiClient';
import { isOtherAccountError } from '../src/modules/integration/domain/talentumErrors';

export type RegenStatus = 'dry_run' | 'updated' | 'skipped' | 'failed';
export interface RegenLine {
  job_posting_id: string;
  status: RegenStatus;
}
export interface RegenPorts {
  listarCandidatos(): Promise<Array<{ jobPostingId: string; projectId: string }>>;
  talentum: Pick<ITalentumApiClient, 'getPrescreening' | 'updatePrescreening'>;
  gerar(jobPostingId: string): Promise<string>;
  gravarLocal(jobPostingId: string, description: string): Promise<void>;
}

async function regenerarUma(ports: RegenPorts, apply: boolean, jobPostingId: string, projectId: string): Promise<RegenStatus> {
  let project;
  try {
    project = await ports.talentum.getPrescreening(projectId);
  } catch (err) {
    return isOtherAccountError(err) ? 'skipped' : 'failed';
  }
  if (project.myRole !== 'OWNER') return 'skipped';
  if (!apply) return 'dry_run';
  try {
    const description = await ports.gerar(jobPostingId);
    try {
      // Perguntas remotas reenviadas intactas (com questionId): só a descrição muda.
      await ports.talentum.updatePrescreening(projectId, {
        title: project.title,
        description,
        questions: project.questions,
        faq: project.faq,
      });
    } catch (err) {
      return isOtherAccountError(err) ? 'skipped' : 'failed';
    }
    await ports.gravarLocal(jobPostingId, description);
    return 'updated';
  } catch {
    return 'failed';
  }
}

export async function regenerarDescricoes(ports: RegenPorts, apply: boolean): Promise<RegenLine[]> {
  const out: RegenLine[] = [];
  for (const c of await ports.listarCandidatos()) {
    out.push({ job_posting_id: c.jobPostingId, status: await regenerarUma(ports, apply, c.jobPostingId, c.projectId) });
  }
  return out;
}

export function parseArgs(argv: string[]): { apply: boolean } {
  const apply = argv.includes('--apply');
  if (apply && argv.includes('--dry-run')) throw new Error('--apply e --dry-run são excludentes');
  return { apply };
}

async function portsReais(): Promise<RegenPorts> {
  const { DatabaseConnection } = await import('../src/shared/database/DatabaseConnection');
  const { TalentumApiClient } = await import('../src/modules/integration/infrastructure/TalentumApiClient');
  const { TalentumDescriptionService } = await import('../src/modules/integration/infrastructure/TalentumDescriptionService');
  const db = DatabaseConnection.getInstance().getPool();
  const svc = new TalentumDescriptionService();
  return {
    listarCandidatos: async () => {
      const r = await db.query(
        `SELECT id, talentum_project_id FROM job_postings
         WHERE deleted_at IS NULL AND talentum_project_id IS NOT NULL AND talentum_description ILIKE '%patolog%'
         ORDER BY id`,
      );
      return r.rows.map((x: { id: string; talentum_project_id: string }) => ({ jobPostingId: x.id, projectId: x.talentum_project_id }));
    },
    talentum: await TalentumApiClient.create(),
    gerar: async (id) => (await svc.composeDescription(id)).description,
    gravarLocal: async (id, description) => {
      await db.query(`UPDATE job_postings SET talentum_description = $1, updated_at = NOW() WHERE id = $2`, [description, id]);
    },
  };
}

/* istanbul ignore next -- entrypoint do CLI: só roda fora de teste (require.main === module) */
if (require.main === module) {
  (async () => {
    const { apply } = parseArgs(process.argv.slice(2));
    const lines = await regenerarDescricoes(await portsReais(), apply);
    for (const l of lines) process.stdout.write(`${JSON.stringify(l)}\n`);
    process.exit(lines.some((l) => l.status === 'failed') ? 1 : 0);
  })().catch(() => {
    process.stderr.write('[ERRO] falha antes de processar (detalhe omitido: pode conter texto clínico)\n');
    process.exit(1);
  });
}
