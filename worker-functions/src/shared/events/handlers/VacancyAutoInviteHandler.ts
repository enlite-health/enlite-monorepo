import { Pool } from 'pg';
import { MatchmakingService } from '../../../modules/matching/infrastructure/MatchmakingService';
import { DEFAULT_RADIUS_KM } from '../../../modules/matching/infrastructure/MatchmakingTypes';
import { logger, reportError } from '../../logging';
import { getRequiredColumns, getRequiredSlugs } from '../../../modules/worker/application/workerDocumentPolicy';
import type { OpenReguaUseCase } from '@modules/regua/application/OpenReguaUseCase';
import type { OpenManualContactUseCase } from '@modules/regua/application/OpenManualContactUseCase';
import type { Clock, ReguaFactsReader, ReguaRepository } from '@modules/regua/application/ports';
import { canReceive } from '@modules/regua/domain/canReceive';
import { inviteRadiusKm, withinRadius } from '@modules/regua/domain/inviteRadius';

// DF-5/SUP-6: a decisão "≥ 50 ATs a ≤ 5 km" precisa VER todos os compatíveis; o teto antigo de 20 a tornaria sempre falsa.
// shortcut: 500 é folga sobre a mediana de 60 ATs a ≤ 30 km (F4); subir se uma vaga passar disso.
const MATCH_TOP_N = 500;

interface VacancyCreatedPayload {
  jobPostingId?: string;
}

interface VacancyGuardRow {
  is_test: boolean;
}

interface WorkerDocumentsRow {
  profession:                    string | null;
  has_documents:                 boolean;
  identity_document_url:         string | null;
  identity_document_back_url:    string | null;
  criminal_record_url:           string | null;
  resume_cv_url:                 string | null;
  at_certificate_url:            string | null;
}

export type VacancyAutoInviteDeps = {
  open: Pick<OpenReguaUseCase, 'execute'>;
  openManual: Pick<OpenManualContactUseCase, 'execute'>;
  facts: Pick<ReguaFactsReader, 'recipient'>;
  repo: Pick<ReguaRepository, 'lastDeclinedAt'>;
  clock: Clock;
  /** `canReceive`: `is_test` só barra em produção. */
  isProduction: boolean;
};

/**
 * Handler para o evento `vacancy.created` (spec 123 T047, DF-5/DF-6/SUP-6). Não envia nada: decide quem entra na Régua 01.
 *
 * Fluxo:
 *   1. Vaga `is_test` → sai sem fazer nada.
 *   2. Matchmaking UMA vez a 30 km (grava INVITED = "Compatibles"); só os recém-compatíveis (alreadyApplied=false) seguem.
 *   3. Raio do convite: 5 km, ou 10 km se há < 50 ATs que PODEM RECEBER (`canReceive`) a ≤ 5 km.
 *   4. No raio e pode receber → abre a R01 (C0 sai pelos passos da régua, nos 2 meios). Fora do raio (ou sem distância) →
 *      nenhuma mensagem, só o sinal MANUAL_OUT_OF_RADIUS. No raio mas sem poder receber → nada.
 *
 * Idempotente: reentrega do evento encontra o INVITED gravado (alreadyApplied) e a R01 já aberta (`opened:false`).
 * Erro por AT não bloqueia os demais. Só ids em log/erro; nada de PII.
 */
export function createVacancyAutoInviteHandler(
  db: Pool,
  deps: VacancyAutoInviteDeps,
): (payload: Record<string, unknown>) => Promise<void> {
  return async (payload: Record<string, unknown>): Promise<void> => {
    const { jobPostingId } = payload as VacancyCreatedPayload;
    if (!jobPostingId || typeof jobPostingId !== 'string') {
      throw new Error('Missing jobPostingId in vacancy.created payload');
    }

    const log = logger.child({ jobPostingId, handler: 'VacancyAutoInvite' });
    log.info('Starting auto-invite');

    const vacancyRes = await db.query<VacancyGuardRow>(
      `SELECT jp.is_test FROM job_postings jp WHERE jp.id = $1 LIMIT 1`,
      [jobPostingId],
    );
    if (vacancyRes.rows.length === 0) {
      log.warn('Job posting not found, skipping');
      return;
    }

    // Guarda de vaga de teste/QA (migration 248, vacancyCrudHelpers.ts is_test): early-return ANTES do matchmaking,
    // que gravaria INVITED. Bloqueio total, mesmo que exista worker is_test elegível (diferente do realm do matchmaking).
    if (vacancyRes.rows[0].is_test === true) {
      log.info('is_test vacancy — skipping auto-invite');
      return;
    }

    // includeIncompleteRegister: cadastro pendente também é compatível (a R01 convida; a R02 cuida do cadastro depois).
    const matchResult = await new MatchmakingService().matchWorkersForJob(jobPostingId, {
      includeIncompleteRegister: true,
      radiusKm: DEFAULT_RADIUS_KM,
      topN: MATCH_TOP_N,
    });
    const candidates = matchResult.candidates.filter(
      (c) => !c.alreadyApplied && (c.workerStatus === 'REGISTERED' || c.workerStatus === 'INCOMPLETE_REGISTER'),
    );
    log.info({ total: matchResult.candidates.length, candidates: candidates.length }, 'Match complete');
    if (candidates.length === 0) return;

    const onError = (err: unknown, workerId: string, source: string): void => {
      const error = err instanceof Error ? err : new Error(String(err));
      log.warn({ workerId, error: error.message }, 'Failed to evaluate invite');
      reportError(error, { source, jobPostingId, workerId });
    };

    // SUP-6: a contagem do raio vem de quem PODE receber. Quem falhou na leitura fica fora de tudo (não vira "não pode").
    const now = deps.clock.now();
    const evaluated: { workerId: string; distanceKm: number | null; receives: boolean }[] = [];
    for (const c of candidates) {
      try {
        const recipient = await deps.facts.recipient(c.workerId);
        const receives = !!recipient && canReceive({
          ...recipient, lastDeclinedAt: await deps.repo.lastDeclinedAt(c.workerId, now), isProduction: deps.isProduction, now,
        }).ok;
        evaluated.push({ workerId: c.workerId, distanceKm: c.distanceKm, receives });
      } catch (err) {
        onError(err, c.workerId, 'VacancyAutoInviteHandler:evaluate');
      }
    }

    const radiusKm = inviteRadiusKm(evaluated.filter((e) => e.receives).map((e) => e.distanceKm));
    let opened = 0;
    let manual = 0;
    let skipped = 0;
    for (const e of evaluated) {
      try {
        if (!withinRadius(e.distanceKm, radiusKm)) {
          if ((await deps.openManual.execute({ workerId: e.workerId, jobPostingId })).opened) manual++;
        } else if (e.receives) {
          if ((await deps.open.execute({ regua: 'R01_INVITE', workerId: e.workerId, jobPostingId })).opened) opened++;
        } else {
          skipped++;
        }
      } catch (err) {
        onError(err, e.workerId, 'VacancyAutoInviteHandler:perCandidate');
      }
    }
    log.info({ radiusKm, opened, manual, skipped }, 'Auto-invite complete');
  };
}

/** Maps required SQL column names to their Spanish labels used in WhatsApp messages. */
const COLUMN_TO_LABEL: Record<string, string> = {
  identity_document_url:      'tu DNI',
  identity_document_back_url: 'el dorso de tu DNI',
  criminal_record_url:        'tus antecedentes penales',
  resume_cv_url:              'tu CV',
  at_certificate_url:         'tu certificado de AT',
};

/**
 * Monta a string de documentos pendentes para o template ar_vacancy_match_incomplete.
 *
 * Faz JOIN com workers para obter a profissão do worker e determina quais colunas
 * são obrigatórias conforme workerDocumentPolicy.getRequiredColumns(profession).
 * Lista apenas as obrigatórias que estiverem NULL.
 *
 * Se TUDO está preenchido (caso raro com status='INCOMPLETE_REGISTER'), retorna
 * o fallback "completar tu perfil".
 */
export async function formatPendingDocuments(db: Pool, workerId: string): Promise<string> {
  const res = await db.query<WorkerDocumentsRow>(
    `SELECT w.profession,
            (wd.worker_id IS NOT NULL) AS has_documents,
            wd.identity_document_url,
            wd.identity_document_back_url,
            wd.criminal_record_url,
            wd.resume_cv_url,
            wd.at_certificate_url
     FROM workers w
     LEFT JOIN worker_documents wd ON wd.worker_id = w.id
     WHERE w.id = $1
     LIMIT 1`,
    [workerId],
  );

  const requiredColumns = getRequiredColumns(res.rows[0]?.profession ?? null);

  if (res.rows.length === 0 || !res.rows[0].has_documents) {
    // Worker não encontrado ou sem linha em worker_documents — todos obrigatórios faltando
    const allLabels = requiredColumns.map(col => COLUMN_TO_LABEL[col]).filter(Boolean);
    return joinWithY(allLabels) || 'completar tu perfil';
  }

  const row = res.rows[0];
  const pending: string[] = [];

  for (const col of requiredColumns) {
    const value = row[col as keyof WorkerDocumentsRow];
    if (!value) {
      const label = COLUMN_TO_LABEL[col];
      if (label) pending.push(label);
    }
  }

  if (pending.length === 0) {
    // Caso raro: status=INCOMPLETE_REGISTER mas todos os docs obrigatórios preenchidos
    return 'completar tu perfil';
  }

  return joinWithY(pending);
}

/**
 * Função irmã de `formatPendingDocuments`: reaproveita a MESMA query SQL e o
 * MESMO `getRequiredColumns`/`getRequiredSlugs` (workerDocumentPolicy.ts) —
 * uma única fonte de verdade sobre "o que é obrigatório por profissão", só
 * trocando o mapeamento final (slug JSONB em vez de label em espanhol).
 *
 * Usada para popular `worker_message_audit.missing_documents` (migration 474)
 * — NUNCA a prosa que `formatPendingDocuments` devolve, que seria dado
 * pessoal sobre os documentos de um worker específico.
 */
export async function computeMissingDocumentSlugs(db: Pool, workerId: string): Promise<string[]> {
  const res = await db.query<WorkerDocumentsRow>(
    `SELECT w.profession,
            (wd.worker_id IS NOT NULL) AS has_documents,
            wd.identity_document_url,
            wd.identity_document_back_url,
            wd.criminal_record_url,
            wd.resume_cv_url,
            wd.at_certificate_url
     FROM workers w
     LEFT JOIN worker_documents wd ON wd.worker_id = w.id
     WHERE w.id = $1
     LIMIT 1`,
    [workerId],
  );

  const rows = res?.rows ?? [];
  const profession = rows[0]?.profession ?? null;
  const requiredColumns = getRequiredColumns(profession);
  const requiredSlugs = getRequiredSlugs(profession);
  // getRequiredColumns/getRequiredSlugs constroem os arrays na MESMA ordem
  // (BASE_* + AT_EXTRA_*) — zip por índice é seguro e não cria 2ª fonte de verdade.
  const columnToSlug = new Map(requiredColumns.map((col, i) => [col, requiredSlugs[i]]));

  if (rows.length === 0 || !rows[0].has_documents) {
    // Worker não encontrado ou sem linha em worker_documents — todos obrigatórios faltando
    return requiredColumns
      .map(col => columnToSlug.get(col))
      .filter((slug): slug is string => Boolean(slug));
  }

  const row = rows[0];
  const missing: string[] = [];
  for (const col of requiredColumns) {
    const value = row[col as keyof WorkerDocumentsRow];
    if (!value) {
      const slug = columnToSlug.get(col);
      if (slug) missing.push(slug);
    }
  }
  return missing;
}

/**
 * Concatena itens com ", " entre os primeiros e " y " antes do último.
 * Ex: ['a', 'b', 'c'] → 'a, b y c'
 *     ['a']           → 'a'
 */
function joinWithY(items: string[]): string {
  if (items.length === 0) return '';
  if (items.length === 1) return items[0];
  const last = items[items.length - 1];
  const rest = items.slice(0, -1);
  return `${rest.join(', ')} y ${last}`;
}
