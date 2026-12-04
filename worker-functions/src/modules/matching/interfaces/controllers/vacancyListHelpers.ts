/**
 * vacancyListHelpers
 *
 * Presentation-layer helpers for VacanciesController.
 * Extracted to keep VacanciesController within the 400-line limit.
 */

import {
  FILLED_POSITION_STAGES,
  POSTULATED_STAGES,
  SELECTED_KANBAN_STAGES,
  toSqlInList,
} from '../../domain/applicationFunnelStages';
import {
  buildScheduleFilter,
  parseDaysCsv,
  parseTimeHHMM,
} from './vacancyScheduleFilter';
import type { Pool } from 'pg';
import { VACANCY_CASE_NUMBER_SQL } from '@shared/sql/vacancyCaseNumberSql';
import {
  vacancyEffectiveJoinSql,
  vacancyEffectiveProvidersNeededSql,
  vacancyEffectiveRequiredProfessionsSql,
  vacancyEffectiveRequiredSexSql,
} from '@shared/sql/vacancyEffectiveFieldsSql';
import { workerNotDisabledSql } from '@shared/database/activeWorkerFilter';
import { workerNotTestSql, excludeTestVacancySql } from '@shared/database/testRealmSql';
import { aptoWhenCompletedSql } from '@shared/database/workerAptoSql';
import { INICIAIS_REDIGIDAS, PATIENT_CONTAINER_CELL, patientNameIsRedacted } from '../../application/patientInVacancyProjection';
import { cicloDeVidaSql, isCicloDeVida, CICLO_POR_STATUS, CICLOS_DE_VIDA, type CicloDeVida, type VacancyStatusValue } from '../../domain/vacancyLifecycle';
import { CORES, corDoSemaforo, corDoSemaforoSql, parseCoresCsv, type CorDoSemaforo } from '../../domain/vacancySemaphore';
import { semaforoContagemSql } from '../../infrastructure/vacancySemaphoreSql';
import { vacancyCaseFilterSql } from '../../infrastructure/vacancyCaseFilterSql';
import {
  tallyKanbanColumns,
  type KanbanTallyRow,
  type FunnelColumnCounts,
} from '../../domain/kanbanColumn';
import { blockedNotPromotedSql, wjaSupersededByBlockedSql } from '../../infrastructure/BlockedApplicationQueryRepository';

// ── Display mappers ────────────────────────────────────────────────────────────

export function getInitials(firstName: string | null, lastName: string | null): string {
  const first = firstName?.charAt(0)?.toUpperCase() || '';
  const last = lastName?.charAt(0)?.toUpperCase() || '';
  return first + last || 'XX';
}

// ── listVacancies query builder ────────────────────────────────────────────────

/** Recorte "não conta quem deu baixa" — mesmo predicado do kanban da vaga. */
const WORKER_ACTIVE_SQL = `${workerNotDisabledSql('wja.worker_id')} AND ${workerNotTestSql('wja.worker_id')}`;

const POSTULATED_SQL = toSqlInList(POSTULATED_STAGES);
const SELECTED_KANBAN_SQL = toSqlInList(SELECTED_KANBAN_STAGES);
const FILLED_POSITION_SQL = toSqlInList(FILLED_POSITION_STAGES);

const LIST_VACANCIES_BASE = `
  SELECT
    jp.id,
    ${VACANCY_CASE_NUMBER_SQL} AS case_number,
    jp.case_ordinal,
    jp.vacancy_number,
    jp.title,
    jp.status,
    jp.is_draft,
    -- estado-automatico-do-paciente F2 (D3): o ciclo de vida sai da tabela do dono (vacancyLifecycle.ts) e o estado do paciente
    -- é p.status lido por junção no momento da leitura — nunca coluna cópia em job_postings. O controller projeta sob o container patient (E6).
    jp.patient_id,
    p.status AS patient_status,
    ${cicloDeVidaSql('jp')} AS lifecycle,
    -- spec 084: motivo da baixa, se a vaga nasceu de serviço e o estado do Talentum (lista "pausar à mão")
    jp.baja_reason,
    (jp.contracted_service_id IS NOT NULL) AS has_service,
    jp.talentum_pause_state,
    p.zone_neighborhood as patient_zone,
    jp.search_start_date,
    jp.created_at,
    jp.updated_at,
    -- Era get_applicant_count(jp.id) (função STABLE no banco, sem recorte de
    -- status). Virou subselect para excluir quem deu baixa na conta e bater com
    -- os contadores abaixo e com o kanban da vaga.
    (SELECT COUNT(*) FROM worker_job_applications wja
      WHERE wja.job_posting_id = jp.id
        AND ${WORKER_ACTIVE_SQL}) AS current_applicants,
    jp.max_applicants,
    -- semaforo-da-vaga F2: n do dono (semaforoContagemSql), materializado UMA vez no LATERAL abaixo; a cor sai de corDoSemaforoSql.
    sem.n AS semaphore_n,
    p.first_name as patient_first_name,
    p.last_name as patient_last_name,
    CASE
      WHEN jp.search_start_date IS NOT NULL
      THEN EXTRACT(DAY FROM NOW() - jp.search_start_date)::INTEGER
      ELSE 0
    END as dias_aberto,
    (SELECT COUNT(*) FROM worker_job_applications wja
      WHERE wja.job_posting_id = jp.id
        AND ${WORKER_ACTIVE_SQL}) as convidados,
    (SELECT COUNT(*) FROM worker_job_applications wja
      WHERE wja.job_posting_id = jp.id
        AND wja.application_funnel_stage IN (${POSTULATED_SQL})
        AND ${WORKER_ACTIVE_SQL}) as postulados,
    (SELECT COUNT(*) FROM worker_job_applications wja
      WHERE wja.job_posting_id = jp.id
        AND wja.application_funnel_stage IN (${SELECTED_KANBAN_SQL})
        AND ${WORKER_ACTIVE_SQL}) as selecionados,
    CASE
      WHEN ${vacancyEffectiveProvidersNeededSql('jp')} IS NOT NULL AND ${vacancyEffectiveProvidersNeededSql('jp')} ~ '^[0-9]+$'
      THEN GREATEST(
        -- quem deu baixa não ocupa a vaga: a posição volta a faltar
        (${vacancyEffectiveProvidersNeededSql('jp')})::INTEGER - (
          -- Fase 4 (DX-4.9, critério 11): SELECTED + QUICK_RESPONSE_TEAM ocupam a posição
          -- da vaga; SELECTED_KANBAN_SQL (linha "selecionados" acima) fica intocado —
          -- espelha só a coluna "Seleccionados" do Kanban, não "quem preenche a vaga".
          SELECT COUNT(*) FROM worker_job_applications wja
          WHERE wja.job_posting_id = jp.id
            AND wja.application_funnel_stage IN (${FILLED_POSITION_SQL})
            AND ${WORKER_ACTIVE_SQL}
        ),
        0
      )
      ELSE NULL
    END as faltantes
  FROM job_postings jp
  ${vacancyEffectiveJoinSql('jp')}
  LEFT JOIN patients p ON jp.patient_id = p.id
  LEFT JOIN patient_addresses pa ON jp.patient_address_id = pa.id
  LEFT JOIN LATERAL (SELECT ${semaforoContagemSql('jp.id')} AS n) sem ON true
  WHERE jp.case_number IS NOT NULL
    AND jp.deleted_at IS NULL
    AND ${excludeTestVacancySql('jp')}
`;

const VALID_STATUSES: ReadonlySet<string> = new Set([
  'SEARCHING',
  'SEARCHING_REPLACEMENT',
  'RAPID_RESPONSE',
  'PENDING_ACTIVATION',
  'ACTIVE',
  'ON_HOLD',
  'SUSPENDED',
  'CLOSED',
  'DE_BAJA',
]);

/** Values accepted for the workerType filter (maps to required_professions column). */
const VALID_WORKER_TYPES: ReadonlySet<string> = new Set(['AT', 'CAREGIVER']);

/** Values accepted for the requiredSex filter. */
const VALID_REQUIRED_SEX: ReadonlySet<string> = new Set(['F', 'M', 'BOTH']);

export interface ListVacanciesFilters {
  /** Escopo de paises JA RESOLVIDO (resolveCountryScope) — obrigatorio; vazio = 0 linhas, nunca "todos". */
  countries: readonly string[];
  search?: unknown;
  /** Spec 113: código do caso (`616#01`) — igualdade exata, independente do `search`. */
  caseCode?: unknown;
  status?: unknown;
  /** E7: ciclo de vida da vaga (`rascunho`|`aberta`|`pausada`|`cerrada`|`baja`) — o SQL sai da MESMA tabela do dono. */
  lifecycle?: unknown;
  /** E7: estado do paciente (`p.status`), sob o container `patient` — sem a célula o controller devolve 403. */
  patientStatus?: unknown;
  /** Filter by required_professions: 'AT' | 'CAREGIVER' */
  workerType?: unknown;
  /** Filter by patient_addresses.state (ILIKE exact value). */
  state?: unknown;
  /** Filter by patient_addresses.city (ILIKE exact value). */
  city?: unknown;
  /** Filter by required_sex: 'F' | 'M' | 'BOTH'. */
  requiredSex?: unknown;
  /**
   * CSV of day-of-week ints (0=Sun … 6=Sat). Vacancy must cover ALL listed days.
   * Example: "1,2,3"
   */
  days?: unknown;
  /** Start of time window "HH:MM". Both timeFrom AND timeTo must be provided. */
  timeFrom?: unknown;
  /** End of time window "HH:MM". Both timeFrom AND timeTo must be provided. */
  timeTo?: unknown;
  /**
   * Spec 084 F2: "Mostrar dadas de baja". Ausente/false = a lista ESCONDE as baixadas; `true` = aparecem (com selo).
   * Filtrar por status DE_BAJA também as mostra. Só consulta — não há reativar (R17).
   */
  includeBaja?: unknown;
  /** Spec 084 F4/R13: `true` = só as vagas na lista "pausar/retomar à mão no Talentum". */
  talentumManual?: unknown;
  /** semaforo-da-vaga F2: CSV de cores (`red`,`yellow`,`green`). Valor fora de `CORES` → `VacancySemaphoreFilterError` (400). Nunca devolve baixada. */
  semaphore?: unknown;
  limit: string;
  offset: string;
}

export interface ListVacanciesQuery {
  baseQuery: string;
  params: unknown[];
  paramIndex: number;
}

const CORES_LISTA = CORES.join(', ');

const isTrue = (v: unknown): boolean => v === true || v === 'true' || v === '1';

/** Filtrar por estado do paciente sem poder LÊ-LO é oráculo (lex P5): o controller traduz em 403 `{ field, cell }`. */
export class PatientStatusFilterForbiddenError extends Error {
  readonly field = 'patientStatus';
  readonly cell = PATIENT_CONTAINER_CELL;
  constructor() {
    super('Forbidden');
  }
}

/** Filtro `semaphore` inválido: o controller traduz em 400 `VACANCY_SEMAPHORE_INVALID` com as duas línguas (a tela traduz pelo código). */
export class VacancySemaphoreFilterError extends Error {
  readonly code = 'VACANCY_SEMAPHORE_INVALID';
  readonly messages = {
    es: `El filtro de semáforo solo acepta: ${CORES_LISTA}.`,
    'pt-BR': `O filtro de semáforo só aceita: ${CORES_LISTA}.`,
  };
  constructor() {
    super('Invalid semaphore filter');
  }
}

/**
 * Filtro `lifecycle` inválido (semaforo-da-vaga F4): o selo só tem `rascunho` e `baja`. `aberta|pausada|cerrada` saíram
 * junto com o estado manual — 400 `VACANCY_LIFECYCLE_INVALID` (es + pt-BR) em vez de ignorar em silêncio.
 */
export class VacancyLifecycleFilterError extends Error {
  readonly code = 'VACANCY_LIFECYCLE_INVALID';
  readonly messages = {
    es: `El filtro de ciclo solo acepta: ${CICLOS_DE_VIDA.join(', ')}. La vacante ya no tiene estado manual.`,
    'pt-BR': `O filtro de ciclo só aceita: ${CICLOS_DE_VIDA.join(', ')}. A vaga não tem mais estado manual.`,
  };
  constructor() {
    super('Invalid lifecycle filter');
  }
}

export function buildListVacanciesQuery(
  filters: ListVacanciesFilters,
  opts: { searchByPatientName?: boolean; canFilterByPatientStatus?: boolean } = {},
): ListVacanciesQuery {
  let baseQuery = LIST_VACANCIES_BASE;
  const params: unknown[] = [];
  let paramIndex = 1;

  if (filters.search) {
    // D286 fase 2 / lex P5: quem não pode LER o nome do paciente não pode FILTRAR por ele — senão
    // a lista redigida vira oráculo de confirmação ("existe vaga do fulano?"). Default `true`
    // preserva o comportamento quando o engine não decidiu (cells = null).
    const porNome = opts.searchByPatientName ?? true;
    baseQuery += porNome
      ? ` AND (
      p.first_name ILIKE $${paramIndex}
      OR p.last_name ILIKE $${paramIndex}
      OR jp.case_number::TEXT ILIKE $${paramIndex}
      OR jp.vacancy_number::TEXT ILIKE $${paramIndex}
      OR jp.title ILIKE $${paramIndex}
    )`
      : ` AND (
      jp.case_number::TEXT ILIKE $${paramIndex}
      OR jp.vacancy_number::TEXT ILIKE $${paramIndex}
      OR jp.title ILIKE $${paramIndex}
    )`;
    params.push(`%${filters.search}%`);
    paramIndex++;
  }

  if (typeof filters.caseCode === 'string' && filters.caseCode.trim() !== '') {
    const byCase = vacancyCaseFilterSql(filters.caseCode, paramIndex);
    baseQuery += byCase.sql;
    params.push(...byCase.params);
    paramIndex += byCase.params.length;
  }

  const pediuCiclo = filters.lifecycle !== undefined && filters.lifecycle !== '';
  if (pediuCiclo && !isCicloDeVida(filters.lifecycle)) throw new VacancyLifecycleFilterError();
  const lifecycle: CicloDeVida | undefined = isCicloDeVida(filters.lifecycle) ? filters.lifecycle : undefined;
  if (lifecycle) {
    baseQuery += ` AND ${cicloDeVidaSql('jp')} = $${paramIndex}`;
    params.push(lifecycle);
    paramIndex++;
  }

  // Valor de banco aceito só por compatibilidade (E7: 084-vagas-antigas-baixa e vacancies-api o usam); a tela não o oferece mais.
  if (typeof filters.status === 'string' && VALID_STATUSES.has(filters.status)) {
    baseQuery += ` AND jp.status = $${paramIndex}`;
    params.push(filters.status);
    paramIndex++;
  } else if (!isTrue(filters.includeBaja) && !isTrue(filters.talentumManual) && lifecycle !== 'baja') {
    // Spec 084 F2: por padrão a lista esconde as dadas de baja (nunca apagadas: R2). A lista manual do Talentum (R13) NÃO as
    // esconde: quase toda vaga que espera pausa à mão é uma baixada.
    baseQuery += ` AND jp.status != 'DE_BAJA'`;
  }

  if (typeof filters.patientStatus === 'string' && filters.patientStatus !== '') {
    if (!(opts.canFilterByPatientStatus ?? true)) throw new PatientStatusFilterForbiddenError();
    baseQuery += ` AND p.status = $${paramIndex}`;
    params.push(filters.patientStatus);
    paramIndex++;
  }

  if (filters.semaphore !== undefined) {
    const cores = parseCoresCsv(filters.semaphore);
    if (cores === null) throw new VacancySemaphoreFilterError();
    // A baixada tem semaphore null (P2): o filtro nunca a devolve, mesmo com include_baja. `n` é o do LATERAL (sem repetir a subquery).
    baseQuery += ` AND ${corDoSemaforoSql('sem.n')} = ANY($${paramIndex}::text[]) AND jp.status <> 'DE_BAJA'`;
    params.push(cores);
    paramIndex++;
  }

  if (isTrue(filters.talentumManual)) {
    baseQuery += ` AND jp.talentum_pause_state IN ('MANUAL_PAUSE', 'MANUAL_RESUME', 'PENDING_PAUSE', 'PENDING_RESUME')`;
  }

  if (typeof filters.workerType === 'string' && VALID_WORKER_TYPES.has(filters.workerType)) {
    baseQuery += ` AND $${paramIndex} = ANY(${vacancyEffectiveRequiredProfessionsSql('jp')})`;
    params.push(filters.workerType);
    paramIndex++;
  }

  if (typeof filters.state === 'string' && filters.state.trim() !== '') {
    baseQuery += ` AND pa.state ILIKE $${paramIndex}`;
    params.push(filters.state.trim());
    paramIndex++;
  }

  if (typeof filters.city === 'string' && filters.city.trim() !== '') {
    baseQuery += ` AND pa.city ILIKE $${paramIndex}`;
    params.push(filters.city.trim());
    paramIndex++;
  }

  if (typeof filters.requiredSex === 'string' && VALID_REQUIRED_SEX.has(filters.requiredSex)) {
    baseQuery += ` AND ${vacancyEffectiveRequiredSexSql('jp')} = $${paramIndex}`;
    params.push(filters.requiredSex);
    paramIndex++;
  }

  // Schedule filter: days CSV + optional HH:MM window.
  const days     = parseDaysCsv(filters.days);
  const timeFrom = parseTimeHHMM(filters.timeFrom);
  const timeTo   = parseTimeHHMM(filters.timeTo);

  const scheduleResult = buildScheduleFilter({ days, timeFrom, timeTo }, paramIndex);
  if (scheduleResult.sql) {
    baseQuery += scheduleResult.sql;
    params.push(...scheduleResult.params);
    paramIndex = scheduleResult.nextParamIndex;
  }

  // Hotfix 18/11: dado BR so para grupo com BR — escopo resolvido no servidor (`= ANY`), sempre; vazio = 0 linhas.
  baseQuery += ` AND jp.country = ANY($${paramIndex}::bpchar[])`;
  params.push([...filters.countries]);
  paramIndex++;

  return { baseQuery, params, paramIndex };
}

/**
 * Contagem por coluna do Kanban para uma PÁGINA de vagas, numa consulta só (não
 * uma por vaga — critério 10). UNION ALL de WJA (agrupada por stage/source/messaged)
 * com tentativas negadas não promovidas (blockedNotPromotedSql; `dismissed` manda a
 * dispensada para REJECTED, o resto para INICIADO — D474), dobrado em JS por
 * tallyKanbanColumns — o MESMO SSOT do Kanban da vaga (Passo 0 (a): não repetir a
 * regra em SQL).
 */
export async function loadStageCounts(db: Pool, jobPostingIds: string[]): Promise<Map<string, FunnelColumnCounts>> {
  const out = new Map<string, FunnelColumnCounts>();
  if (jobPostingIds.length === 0) return out;
  const { rows } = await db.query(
    `SELECT wja.job_posting_id AS id, 'wja' AS kind, wja.application_funnel_stage AS stage, wja.source,
            (wja.messaged_at IS NOT NULL) AS messaged, COUNT(*)::int AS n,
            false AS dismissed,
            -- Spec 067: o apto entra na coluna E no GROUP BY (8), senão Completado apto e não apto somariam juntos.
            ${aptoWhenCompletedSql('wja.application_funnel_stage', 'wja.worker_id')} AS apto
       FROM worker_job_applications wja
      WHERE wja.job_posting_id = ANY($1::uuid[]) AND ${WORKER_ACTIVE_SQL}
        AND NOT ${wjaSupersededByBlockedSql('wja')}
      GROUP BY 1, 2, 3, 4, 5, 8
     UNION ALL
     SELECT wba.job_posting_id, 'blocked', NULL, NULL, false, COUNT(*)::int,
            (wba.dismissed_at IS NOT NULL) AS dismissed,
            NULL::boolean AS apto
       FROM worker_blocked_applications wba
      WHERE wba.job_posting_id = ANY($1::uuid[]) AND ${blockedNotPromotedSql('wba')} AND ${workerNotTestSql('wba.worker_id')}
      GROUP BY 1, 7, 8`,
    [jobPostingIds],
  );
  const byId = new Map<string, KanbanTallyRow[]>();
  for (const r of rows) (byId.get(r.id) ?? byId.set(r.id, []).get(r.id)!).push(r);
  for (const id of jobPostingIds) out.set(id, tallyKanbanColumns(byId.get(id) ?? []));
  return out;
}

/**
 * Última ação para uma PÁGINA de vagas, numa consulta só
 * (irmã de `loadStageCounts` — DX-3.4). `lastActionAt` = GREATEST(última nota,
 * último movimento de funil de qualquer WJA da vaga, publicação na Talentum);
 * NUNCA `updated_at` (DX-3.5 — sabotagem futura testada em P6). Os "dias sem
 * divulgação" saíram do DTO na spec 046 F1.
 */
export interface VacancyActivity {
  lastActionAt: string | null;
}

export async function loadVacancyActivity(db: Pool, jobPostingIds: string[]): Promise<Map<string, VacancyActivity>> {
  const out = new Map<string, VacancyActivity>();
  if (jobPostingIds.length === 0) return out;
  const { rows } = await db.query(
    `SELECT jp.id,
            GREATEST(
              (SELECT MAX(n.occurred_at) FROM job_posting_notes n WHERE n.job_posting_id = jp.id),
              (SELECT MAX(h.created_at) FROM worker_job_application_stage_history h
                 JOIN worker_job_applications w ON w.id = h.application_id
                WHERE w.job_posting_id = jp.id AND ${workerNotTestSql('w.worker_id')}),
              jp.talentum_published_at
            ) AS last_action_at
       FROM job_postings jp
      WHERE jp.id = ANY($1::uuid[])`,
    [jobPostingIds],
  );
  for (const r of rows) out.set(r.id, {
    lastActionAt: r.last_action_at ? new Date(r.last_action_at).toISOString() : null });
  for (const id of jobPostingIds) if (!out.has(id)) out.set(id, { lastActionAt: null });
  return out;
}

// ── Row mapper ─────────────────────────────────────────────────────────────────

export interface VacancyListRow {
  id: string;
  patient_first_name: string | null;
  patient_last_name: string | null;
  case_number: number | null;
  case_ordinal: number | null;
  vacancy_number: number;
  status: string | null;
  is_draft: boolean | null;
  /** Ciclo de vida (tabela do dono, SQL gerado) — o front traduz pelo i18n. */
  lifecycle?: CicloDeVida | null;
  patient_id?: string | null;
  patient_status?: string | null;
  redacted?: { patient?: true };
  baja_reason?: string | null;
  has_service?: boolean | null;
  /** `n` do semáforo (COUNT do fragmento do dono; `pg` devolve int como número, bigint como texto). */
  semaphore_n?: number | string | null;
  talentum_pause_state?: string | null;
  dias_aberto: number | null;
  convidados: number | string | null;
  postulados: number | string | null;
  selecionados: number | string | null;
  faltantes: number | string | null;
}

/** P2: `null` tem UM sentido — vaga dada de baixa. O ciclo vem da tabela do dono (`CICLO_POR_STATUS`), sem literal de status aqui. */
function semaphoreOf(row: VacancyListRow): { n: number; color: CorDoSemaforo } | null {
  const baixada = CICLO_POR_STATUS[row.status as VacancyStatusValue] === 'baja';
  const n = Number(row.semaphore_n ?? 0);
  return baixada ? null : { n, color: corDoSemaforo(n) };
}

export function mapVacancyListRow(row: VacancyListRow) {
  // D286 fase 2: a linha já chegou projetada (`projectPatientInVacancy`); com o nome redigido
  // as iniciais não podem ser as do rótulo.
  const redigido = patientNameIsRedacted(row);
  return {
    id: row.id,
    initials: redigido ? INICIAIS_REDIGIDAS : getInitials(row.patient_first_name, row.patient_last_name),
    name: `${row.patient_first_name || ''} ${row.patient_last_name || ''}`.trim(),
    email: '',
    caseNumber: row.case_number ?? null,
    caseOrdinal: row.case_ordinal ?? null,
    vacancyNumber: row.vacancy_number,
    statusRaw: row.status,
    lifecycle: row.lifecycle ?? null,
    patient_id: row.patient_id ?? null,
    // Sem a chave quando a vaga não tem paciente (a projeção apagou); `null` + `redacted.patient` quando falta a célula (E6).
    ...('patient_status' in row ? { patient_status: row.patient_status ?? null } : {}),
    ...(row.redacted ? { redacted: row.redacted } : {}),
    is_draft: row.is_draft === true,
    bajaReason: row.baja_reason ?? null,
    hasService: row.has_service === true,
    talentumPauseState: row.talentum_pause_state ?? null,
    semaphore: semaphoreOf(row),
    diasAberto: row.dias_aberto?.toString().padStart(2, '0') ?? '00',
    convidados: row.convidados?.toString().padStart(2, '0') ?? '00',
    postulados: row.postulados?.toString().padStart(2, '0') ?? '00',
    selecionados: row.selecionados?.toString().padStart(2, '0') ?? '00',
    faltantes: row.faltantes != null ? row.faltantes.toString().padStart(2, '0') : null,
  };
}
