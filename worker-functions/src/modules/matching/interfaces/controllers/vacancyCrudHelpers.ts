/**
 * vacancyCrudHelpers
 *
 * Module-level helpers for VacancyCrudController.
 * Extracted to keep VacancyCrudController within the 400-line limit.
 */

import type { Pool } from 'pg';
import { caseOrdinalFromServiceSql } from '@shared/sql/caseOrdinalSql';
import { captureEntityDiff } from '@shared/audit/captureEntityDiff';
import type { EntityFieldDiff } from '@shared/audit/types';
import { resolveScheduleText } from '../../infrastructure/formatScheduleToText';
import { applyEffectiveAgeRange } from '@modules/case/domain/ProviderAgeBandMapping';
import {
  BAJA_REFUSAL_MESSAGES,
  DE_BAJA_STATUS,
  refusesCloseOfActiveServiceVacancy,
} from '../../domain/VacancyBajaPolicy';
import {
  vacancyEffectiveAgeRangeSql,
  vacancyEffectiveJoinSql,
  vacancyEffectivePaymentDaySql,
  vacancyEffectiveProvidersNeededSql,
  vacancyEffectiveRequiredExperienceSql,
  vacancyEffectiveRequiredProfessionsSql,
  vacancyEffectiveRequiredSexSql,
  vacancyEffectiveScheduleSql,
  vacancyEffectiveWorkScheduleSql,
  vacancyRawColumnsSql,
} from '@shared/sql/vacancyEffectiveFieldsSql';

export interface VacancyInsertParams {
  vacancyNumber: number;
  case_number: any;
  computedTitle: string;
  patient_id: any;
  required_professions: any;
  required_sex: any;
  age_range_min: any;
  age_range_max: any;
  worker_profile_sought: any;
  required_experience: any;
  worker_attributes: any;
  schedule: any;
  work_schedule: any;
  providers_needed: any;
  salary_text: any;
  payment_day: any;
  daily_obs: any;
  patient_address_id: any;
  /** ISO date (YYYY-MM-DD) or full timestamp. Defaults to NOW() in the SQL when null. */
  published_at?: string | null;
  /** ISO date (YYYY-MM-DD) or full timestamp. Optional — left NULL when not provided. */
  closes_at?: string | null;
  /**
   * Guarda de vaga de teste/QA (migration 248). Quando true, o
   * VacancyAutoInviteHandler pula matchmaking/WJA/outbox por completo ao
   * processar o domain event `vacancy.created`. Default: false.
   */
  is_test?: boolean;
  /**
   * Permite a vaga nascer publicável (is_draft=false) SEM passar pelo
   * PublishVacancyToTalentumUseCase. Só tem efeito quando is_test=true
   * (ver buildInsertParams) — vaga real sempre nasce is_draft=true (DEFAULT
   * da migration 168), porque só o publish no Talentum pode destravar isso.
   * Existe para a fixture de E2E: ela precisa de uma vaga publicável sem
   * tocar Talentum/Vertex (canal real proibido em teste).
   */
  is_draft?: boolean;
  /**
   * De qual serviço contratado esta vaga nasceu (migration 320, spec 013 bloco C). NULL para
   * `POST /vacancies` normal (o operador cria a vaga direto, sem passar por um serviço) e para
   * `activate` de paciente sem nenhum serviço declarado (fallback por endereço).
   */
  contracted_service_id?: string | null;
}

/**
 * Ninguém grava `job_postings.status` pela API: "no ar" é `vacancyPublication.ts` e o estado do paciente é automático
 * (semaforo-da-vaga F4, D1). `POST`/`PUT` com `status` recusam com 400 `VACANCY_STATUS_NOT_WRITABLE`, es + pt-BR.
 * Escritores de sistema (default de criação, baja por serviço, corte legado) não passam por aqui e não mudam (E10).
 */
export const VACANCY_STATUS_NOT_WRITABLE_MESSAGES = {
  es: 'El estado de la vacante no se edita: la vacante sale al aire sola al lanzarse, y pausa con el paciente. Para darla de baja usá "Dar de baja".',
  'pt-BR': 'O estado da vaga não é editável: a vaga vai ao ar sozinha ao ser lançada e pausa junto com o paciente. Para encerrá-la use "Dar de baixa".',
} as const;

export interface ClientStatusRefusal {
  status: 400;
  code: 'VACANCY_STATUS_NOT_WRITABLE';
  error: string;
  messages: typeof VACANCY_STATUS_NOT_WRITABLE_MESSAGES;
}

/** `undefined` = o cliente não mandou status (nada a validar). Qualquer outro valor, inclusive `null`, é recusa. */
export function clientStatusRefusal(status: unknown): ClientStatusRefusal | null {
  return status === undefined
    ? null
    : {
        status: 400,
        code: 'VACANCY_STATUS_NOT_WRITABLE',
        error: VACANCY_STATUS_NOT_WRITABLE_MESSAGES['pt-BR'],
        messages: VACANCY_STATUS_NOT_WRITABLE_MESSAGES,
      };
}

export const OPERATIONAL_EDITABLE_FIELDS = new Set(['schedule']);

export const FULL_ALLOWED_UPDATE_FIELDS = [
  'title', 'case_number', 'patient_id', 'patient_address_id',
  'required_professions', 'required_sex',
  'age_range_min', 'age_range_max',
  'worker_profile_sought', 'required_experience', 'worker_attributes',
  'schedule', 'work_schedule',
  'providers_needed', 'salary_text', 'payment_day',
  'daily_obs',
  'published_at', 'closes_at',
];

/**
 * SOURCE_LOCKED_FIELDS — as colunas de `job_postings` cujo valor vem do
 * paciente/serviço contratado (F3, `docs`/`fatos-medidos.md` da change
 * `completar-vacante-em-rascunho`), não do recrutamento. Fonte única: o
 * dono é `buildInsertParams` (via `pickSourceLockedFields`, abaixo) — é o
 * MESMO código que preenche essas colunas no INSERT do foguete
 * (`ActivateRecruitmentUseCase`). `GET /vacancies/:id` devolve esta lista
 * como `locked_fields` quando `contracted_service_id IS NOT NULL`, e `PUT
 * /vacancies/:id` (`authorizeVacancyUpdate`, abaixo) recusa com 422 qualquer
 * body que toque uma destas chaves na mesma condição — rascunho ou
 * publicada, porque a origem não muda de dono ao publicar.
 *
 * Coluna nova preenchida pelo foguete que não entrar aqui NÃO pode ser lida
 * de `pickSourceLockedFields` (o tipo não deixa) — e se alguém sabotar isso
 * por fora, o teste de paridade (`ActivateRecruitmentUseCase.sourceLockedFields.test.ts`,
 * `-t "paridade"`) morre.
 */
export const SOURCE_LOCKED_FIELDS = [
  'case_number',
  'patient_id',
  'patient_address_id',
  'contracted_service_id',
  'age_range_min',
  'age_range_max',
  'schedule',
  'providers_needed',
  // 057/D523 (F3): os 5 campos de recrutamento também moram no serviço contratado (`patient_contracted_services`);
  // a vaga com serviço não os guarda nem edita (os leitores buscam pela peça de campos efetivos, F2).
  'required_sex',
  'required_professions',
  'required_experience',
  'work_schedule',
  'payment_day',
] as const satisfies readonly (keyof VacancyInsertParams)[];

export type SourceLockedField = (typeof SOURCE_LOCKED_FIELDS)[number];

/**
 * Extrai de `p` só os campos travados pela origem (`SOURCE_LOCKED_FIELDS`).
 * `buildInsertParams` consome isto para montar as colunas do INSERT que vêm
 * do serviço — nunca lê `p.case_number`/`p.patient_id`/etc. direto para
 * essas 13 colunas. O tipo de retorno (`Pick<VacancyInsertParams,
 * SourceLockedField>`) é o que faz uma coluna nova "não compilar" sem
 * entrar na constante: não dá para ler `locked.<campo>` se `<campo>` não
 * está em `SOURCE_LOCKED_FIELDS`.
 */
export function pickSourceLockedFields(
  p: VacancyInsertParams,
): Pick<VacancyInsertParams, SourceLockedField> {
  const out = {} as Pick<VacancyInsertParams, SourceLockedField>;
  for (const field of SOURCE_LOCKED_FIELDS) {
    out[field] = p[field];
  }
  return out;
}

export type UpdateAuthorizationResult =
  | {
      kind: 'error';
      status: number;
      error: string;
      lockedFields?: readonly string[];
      /** Spec 084: código estável + mensagem es/pt-BR (a tela traduz pelo código). */
      code?: string;
      messages?: { es: string; 'pt-BR': string };
    }
  | { kind: 'ok'; isDraft: boolean; currentStatus: string | null };

/**
 * Validates that a PUT /api/admin/vacancies/:id is allowed:
 *   - status (when present) is refused: 400 VACANCY_STATUS_NOT_WRITABLE
 *   - vacancy must exist
 *   - when is_draft=false: only OPERATIONAL_EDITABLE_FIELDS are allowed
 *   - when is_draft=true and patient_id is changing: new patient must exist
 *   - when is_draft=true and patient_address_id is changing: address must
 *     belong to the (current or new) patient AND be active (archived_at IS NULL)
 *
 * is_draft is the canonical "incomplete publication" flag (migration 168).
 * Decoupled from status — a vaga fica fora do ar enquanto is_draft=true,
 * até o publish no Talentum virar a flag.
 */
export async function authorizeVacancyUpdate(
  db: Pool,
  vacancyId: string,
  updates: Record<string, unknown>,
): Promise<UpdateAuthorizationResult> {
  // semaforo-da-vaga F4: ninguém grava `status` (400 `VACANCY_STATUS_NOT_WRITABLE`). O corpo é validado ANTES de buscar a vaga (como no
  // main): o PUT com status dá 400 existindo a vaga ou não. R17 (vaga baixada, 409) vale para os demais campos.
  const recusa = clientStatusRefusal(updates.status);
  if (recusa) return { kind: 'error', ...recusa };

  const currentRow = await db.query<{
    status: string | null;
    is_draft: boolean | null;
    patient_id: string | null;
    contracted_service_id: string | null;
    service_active: boolean | null;
  }>(
    `SELECT jp.status, jp.is_draft, jp.patient_id, jp.contracted_service_id, pcs.active AS service_active
       FROM job_postings jp
       LEFT JOIN patient_contracted_services pcs ON pcs.id = jp.contracted_service_id
      WHERE jp.id = $1 AND jp.deleted_at IS NULL`,
    [vacancyId],
  );
  if (currentRow.rows.length === 0) {
    return { kind: 'error', status: 404, error: 'Vacancy not found' };
  }
  const currentStatus = currentRow.rows[0].status;

  // Spec 084 R17 (REGRA DURA): vaga baixada é só consulta. NENHUM campo muda por aqui (o `status` já foi recusado acima, 400); a
  // única volta é a reativação do serviço que a baixou. Roda antes de qualquer outra regra de campo.
  if (currentStatus === DE_BAJA_STATUS) {
    return {
      kind: 'error',
      status: 409,
      code: 'VACANCY_DE_BAJA_NO_REACTIVATION',
      error: BAJA_REFUSAL_MESSAGES.VACANCY_DE_BAJA_NO_REACTIVATION['pt-BR'],
      messages: BAJA_REFUSAL_MESSAGES.VACANCY_DE_BAJA_NO_REACTIVATION,
    };
  }

  // Spec 084 F5 (R4/P1): vaga de serviço ATIVO nunca é encerrada, só pausada (ON_HOLD) — recusado pelo servidor.
  if (
    refusesCloseOfActiveServiceVacancy(updates.status, {
      contractedServiceId: currentRow.rows[0].contracted_service_id,
      serviceActive: currentRow.rows[0].service_active,
    })
  ) {
    return {
      kind: 'error',
      status: 409,
      code: 'CLOSE_ACTIVE_SERVICE_VACANCY_REFUSED',
      error: BAJA_REFUSAL_MESSAGES.CLOSE_ACTIVE_SERVICE_VACANCY_REFUSED['pt-BR'],
      messages: BAJA_REFUSAL_MESSAGES.CLOSE_ACTIVE_SERVICE_VACANCY_REFUSED,
    };
  }
  const isDraft = currentRow.rows[0].is_draft === true;
  const contractedServiceId = currentRow.rows[0].contracted_service_id;
  const effectivePatientId =
    typeof updates.patient_id === 'string' && updates.patient_id
      ? (updates.patient_id as string)
      : currentRow.rows[0].patient_id;

  // F3/fase-1 (`completar-vacante-em-rascunho`): a vaga nascida do foguete tem
  // `contracted_service_id` — os campos de SOURCE_LOCKED_FIELDS vêm do
  // paciente/serviço, não do recrutamento, e continuam travados MESMO
  // publicada (a origem não muda de dono ao publicar). Roda ANTES do gate de
  // rascunho/publicada abaixo — o 422 é a regra mais específica.
  if (contractedServiceId != null) {
    const lockedFields = SOURCE_LOCKED_FIELDS.filter((f) => f in updates);
    if (lockedFields.length > 0) {
      return {
        kind: 'error',
        status: 422,
        error: `Campos travados pela origem (paciente/serviço contratado) não podem ser editados: ${lockedFields.join(', ')}.`,
        lockedFields,
      };
    }
  }

  if (!isDraft) {
    const forbidden = Object.keys(updates).filter(f => !OPERATIONAL_EDITABLE_FIELDS.has(f));
    if (forbidden.length > 0) {
      return {
        kind: 'error',
        status: 403,
        error: `Forbidden fields for vacancy in status "${currentStatus}": ${forbidden.join(', ')}. Only schedule can be edited.`,
      };
    }
  }

  if (isDraft && 'patient_id' in updates) {
    const newPatientId = updates.patient_id;
    if (newPatientId === null || newPatientId === '' || typeof newPatientId !== 'string') {
      return {
        kind: 'error',
        status: 400,
        error: 'patient_id não pode ser removido de uma vaga existente.',
      };
    }
    const patientCheck = await db.query<{ id: string }>(
      'SELECT id FROM patients WHERE id = $1 AND deleted_at IS NULL',
      [newPatientId],
    );
    if (patientCheck.rows.length === 0) {
      return {
        kind: 'error',
        status: 400,
        error: 'patient_id inválido — paciente não encontrado ou foi removido.',
      };
    }
  }

  if (isDraft && 'patient_address_id' in updates && updates.patient_address_id) {
    const ownerCheck = await db.query(
      `SELECT 1
         FROM patient_addresses pa
        WHERE pa.id = $1
          AND pa.patient_id = $2
          AND pa.archived_at IS NULL`,
      [updates.patient_address_id, effectivePatientId],
    );
    if (ownerCheck.rows.length === 0) {
      return {
        kind: 'error',
        status: 400,
        error: 'patient_address_id não pertence ao patient_id informado ou foi arquivado',
      };
    }
  }

  return { kind: 'ok', isDraft, currentStatus };
}

/** Mesma expressão do vínculo (`caseOrdinalFromServiceSql`); aqui o serviço é o $23 do INSERT. */
export const CASE_ORDINAL_FROM_SERVICE_SQL = caseOrdinalFromServiceSql('$23');

export function buildInsertQuery(): string {
  // `published_at` defaults to NOW() when the caller passes NULL — matches the
  // product rule that publication date auto-fills with today if left blank.
  // `closes_at` stays NULL when not provided (optional).
  //
  // `case_ordinal` (spec 084, migration 563): derivado do SERVIÇO ($23) dentro do próprio INSERT — ver `CASE_ORDINAL_FROM_SERVICE_SQL`.
  // RETURNING com lista explícita e SEM join: este INSERT roda também em client cru (sem identidade). O horário
  // efetivo da resposta é lido depois, por `withEffectiveFields`.
  return `
    INSERT INTO job_postings (
      vacancy_number, case_number, title, patient_id,
      required_professions, required_sex,
      age_range_min, age_range_max,
      worker_profile_sought, required_experience, worker_attributes,
      schedule, work_schedule,
      providers_needed, salary_text, payment_day,
      daily_obs,
      patient_address_id,
      status,
      published_at, closes_at,
      country,
      is_test,
      contracted_service_id,
      is_draft,
      case_ordinal
    ) VALUES (
      $1, $2, $3, $4,
      $5, $6,
      $7, $8,
      $9, $10, $11,
      $12, $13,
      $14, $15, $16,
      $17,
      $18,
      $19,
      COALESCE($20::timestamptz, NOW()), $21::timestamptz,
      'AR',
      $22,
      $23,
      $24,
      ${CASE_ORDINAL_FROM_SERVICE_SQL}
    )
    RETURNING ${vacancyRawColumnsSql()}
  `;
}

/**
 * Troca os campos CRUS da linha escrita pelos EFETIVOS (`schedule`, `providers_needed`, os 5 de recrutamento (057) e a faixa etária: os do serviço, se
 * a vaga tem serviço). Lê por `db.query` — o proxy do pool desvia para o client fixado da request, COM identidade — depois do
 * COMMIT, nunca no client cru da transação. Vaga que a sessão não enxerga mais (ou sem linha) devolve a linha como veio.
 * Campo novo efetivo entra aqui, pela peça — nunca num helper paralelo.
 */
export async function withEffectiveFields<T extends Record<string, unknown>>(db: Pool, row: T): Promise<T> {
  const r = await db.query(
    `SELECT ${vacancyEffectiveScheduleSql('jp')} AS schedule,
            ${vacancyEffectiveProvidersNeededSql('jp')} AS providers_needed,
            ${vacancyEffectiveRequiredSexSql('jp')} AS required_sex,
            ${vacancyEffectiveRequiredProfessionsSql('jp')} AS required_professions,
            ${vacancyEffectiveRequiredExperienceSql('jp')} AS required_experience,
            ${vacancyEffectiveWorkScheduleSql('jp')} AS work_schedule,
            ${vacancyEffectivePaymentDaySql('jp')} AS payment_day,
            ${vacancyEffectiveAgeRangeSql('jp')}
       FROM job_postings jp ${vacancyEffectiveJoinSql('jp')}
      WHERE jp.id = $1`,
    [row.id],
  );
  if (r.rows.length === 0) return row;
  const eff = applyEffectiveAgeRange(r.rows[0]);
  return {
    ...row,
    schedule: eff.schedule,
    schedule_days_hours: resolveScheduleText(eff.schedule, row.schedule_days_hours as string | null | undefined),
    providers_needed: eff.providers_needed,
    required_sex: eff.required_sex,
    required_professions: eff.required_professions,
    required_experience: eff.required_experience,
    work_schedule: eff.work_schedule,
    payment_day: eff.payment_day,
    age_range_min: eff.age_range_min,
    age_range_max: eff.age_range_max,
  };
}

// ─── Diff helper (Onda A — pure, no DB) ──────────────────────────────────────

/**
 * VacancyFieldDiff: alias de EntityFieldDiff para compatibilidade com callers
 * existentes que importam este tipo daqui.
 */
export type VacancyFieldDiff = EntityFieldDiff;

/**
 * captureVacancyDiff
 *
 * Função pura que compara dois snapshots de uma vaga e retorna apenas os campos
 * que realmente mudaram, filtrados pela lista de campos permitidos.
 *
 * Delega para captureEntityDiff (shared/audit) — a lógica de diff mora lá.
 * API pública preservada: mesma assinatura e tipo de retorno que os callers usam.
 *
 * @param before        - Snapshot da vaga antes da mutação (objeto plano).
 * @param after         - Snapshot da vaga após a mutação (objeto plano).
 * @param allowedFields - Whitelist de campos a inspecionar (ex: FULL_ALLOWED_UPDATE_FIELDS).
 * @returns Array de { field, before, after } apenas para campos que mudaram.
 */
export function captureVacancyDiff(
  before: Record<string, unknown>,
  after: Record<string, unknown>,
  allowedFields: readonly string[],
): VacancyFieldDiff[] {
  return captureEntityDiff(before, after, allowedFields);
}

export function buildInsertParams(p: VacancyInsertParams): unknown[] {
  // Escrita de sistema: a vaga nasce PENDING_ACTIVATION e fica fora do ar até ser lançada (`is_draft`); ninguém escolhe status.
  const status = 'PENDING_ACTIVATION';

  // Vaga real SEMPRE nasce is_draft=true (mesmo comportamento de sempre — só
  // o publish no Talentum destrava). A exceção é restrita a is_test=true:
  // fixture de E2E precisa nascer publicável sem tocar Talentum/Vertex.
  const isDraft = !(p.is_test === true && p.is_draft === false);

  // As 13 colunas que vêm do paciente/serviço (SOURCE_LOCKED_FIELDS) são lidas
  // SÓ daqui — nunca de `p.<campo>` direto — para que o INSERT e o `locked_fields`
  // do GET/PUT nunca divirjam (fonte única, teste de paridade).
  const locked = pickSourceLockedFields(p);

  return [
    p.vacancyNumber,
    locked.case_number,
    p.computedTitle,
    locked.patient_id,
    // 057/D523: vaga COM serviço grava NULL nos 5 de recrutamento (o valor mora no serviço; `required_professions`
    // é NULL, não `[]`); vaga manual segue gravando os próprios.
    locked.contracted_service_id == null ? locked.required_professions ?? [] : null,
    locked.contracted_service_id == null ? locked.required_sex ?? null : null,
    // F6: idem para a faixa etária — vaga COM serviço grava NULL (a faixa é derivada de `provider_age_band` do serviço
    // por `applyEffectiveAgeRange`); vaga manual segue gravando a própria faixa.
    locked.contracted_service_id == null ? locked.age_range_min ?? null : null,
    locked.contracted_service_id == null ? locked.age_range_max ?? null : null,
    p.worker_profile_sought ?? null,
    locked.contracted_service_id == null ? locked.required_experience ?? null : null,
    p.worker_attributes ?? null,
    // F2 (vaga-le-do-servico-contratado): vaga COM serviço não grava o horário — o valor mora no serviço
    // (`patient_contracted_services.schedule`) e os leitores o buscam pela peça de campos efetivos.
    // Vaga manual (sem serviço) segue gravando o próprio horário.
    locked.contracted_service_id == null && locked.schedule ? JSON.stringify(locked.schedule) : null,
    locked.contracted_service_id == null ? locked.work_schedule ?? null : null,
    // F5: idem para a quantidade de prestadores — vaga COM serviço grava NULL (o valor mora em
    // `patient_contracted_services.providers_needed`); vaga manual segue gravando o próprio valor.
    locked.contracted_service_id == null ? locked.providers_needed : null,
    p.salary_text ?? 'A convenir',
    locked.contracted_service_id == null ? locked.payment_day ?? null : null,
    p.daily_obs ?? null,
    locked.patient_address_id ?? null,
    status,
    p.published_at ?? null,
    p.closes_at ?? null,
    p.is_test === true,
    locked.contracted_service_id ?? null,
    isDraft,
  ];
}
