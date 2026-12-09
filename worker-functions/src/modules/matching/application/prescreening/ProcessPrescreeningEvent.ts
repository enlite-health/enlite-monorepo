import * as crypto from 'crypto';
import { Pool, PoolClient } from 'pg';
import { txBoundPool } from '@shared/database/txBoundPool';
import { TalentumPrescreeningRepository } from '../../infrastructure/TalentumPrescreeningRepository';
import type { TalentumDivergenceKind } from '../../domain/TalentumPrescreening';
import { TalentumPrescreeningResponseParsed } from '@modules/integration';
import { PubSubClient } from '@shared/events/PubSubClient';
import { normalizePhoneAR, generatePhoneCandidates } from '@shared/utils/phoneNormalization';
import { resolveCanonicalWorkerId, MAX_MERGE_DEPTH } from '@shared/database/resolveCanonicalWorkerId';
import { resolveLiveCanonicalWorkerIds } from '@shared/database/resolveLiveCanonicalWorkerIds';
import { reportError, logger } from '@shared/logging';
import { maskPhoneForLog } from '@shared/utils/phoneMask';
import { maskEmailForLog } from '@shared/utils/emailMask';
import {
  deriveFunnelStage, toPersistedFunnelStage, applyNotQualifiedTransition, applyExpiredTransition, revertAutoRejectionOnPositiveVerdict, insertPrescreeningWorker,
  detectManualChange, evaluateFunnelGuard, mirrorStatusFor, PRESCREENING_MANUAL_ACTOR_ID, PRESCREENING_EXPIRED_REASON,
} from './prescreeningFunnel';
import { TalentumWebhookAlarmNotifier } from '../TalentumWebhookAlarmNotifier';
import { stampActorOnClient } from '@shared/database/actorContext';
import { PrescreeningQuestionsWriter } from '../PrescreeningQuestionsWriter';
import { parseCaseTitleReference } from '@shared/utils/parseCaseTitleReference';
import { formatCaseNumberTitle } from '@shared/utils/caseNumberFormat';
import { vacancyIsDeBaja } from '../../interfaces/controllers/vacancyDeBajaGuard';
import type { TalentumCardOutcome } from '../../domain/TalentumCardOutcome';

/** Entrada do consumidor: mesma forma do payload já validado (o adaptador do webhook repassa sem traduzir; os eventos novos, DF-6, entram por outra rota). */
export type PrescreeningEventInput = TalentumPrescreeningResponseParsed;

const TAG = '[ProcessTalentumPrescreening]';

/**
 * Um Error DISTINTO por tipo de divergência: mensagem e stack sintético próprios, para o Cloud Error Reporting agrupar
 * cada tipo no seu grupo (a stack real seria a mesma para os cinco e eles cairiam num grupo só).
 */
function divergenceError(kind: TalentumDivergenceKind): Error {
  const err = new Error(`${TAG} divergência webhook × card: ${kind}`);
  err.name = `TalentumDivergence_${kind}`;
  err.stack = `${err.name}: ${err.message}\n    at ProcessTalentumPrescreening.divergence.${kind} (talentum-webhook)`;
  return err;
}

export type WebhookEnvironment = 'production' | 'test';

export interface ProcessPrescreeningEventOptions {
  environment?: WebhookEnvironment;
  dryRun?: boolean;
  /**
   * T-095-30: transação que o chamador (processador da inbox) já segura. Com ela, TODO acesso a banco do evento roda
   * nessa conexão (`txBoundPool`: BEGIN/COMMIT internos viram SAVEPOINT) — nenhuma 2ª conexão do pool. Sem ela, como antes.
   */
  client?: PoolClient;
  /** Com `client`: efeitos externos (Pub/Sub) só depois do COMMIT do chamador, não no meio da transação dele. */
  afterCommit?: (effect: () => Promise<void>) => void;
}

export interface ProcessPrescreeningEventResult {
  prescreeningId: string;
  talentumPrescreeningId: string;
  workerId: string | null;
  jobPostingId: string | null;
  resolved: { worker: boolean; jobPosting: boolean };
  /** O que o evento fez NO CARD do Kanban (spec 111). `null` só no dryRun: nem persiste nem toca o card. */
  cardOutcome: TalentumCardOutcome | null;
}

/**
 * Resultado no card pela etapa ANTERIOR × FINAL (depois do upsert e da reversão) × PEDIDA. A reversão de rejeição
 * automática, que tira o card de REJECTED, cai no 1º caso (final ≠ anterior) sem tratamento próprio.
 */
function cardOutcomeOf(previousStage: string | null, finalStage: string, requestedStage: string): TalentumCardOutcome {
  if (finalStage !== previousStage) return 'CARD_MOVED';
  return finalStage === requestedStage ? 'CARD_SAME_STAGE' : 'CARD_KEPT_HIGHER_STAGE';
}

/** Vaga resolvida + o CAMINHO: `viaId` = pelo `talentum_prescreening_id` (a dona); false = só pelo título. */
interface ResolvedJobPosting {
  id: string | null;
  viaId: boolean;
}

export interface LookupOpts {
  /** Inclui worker fundido (`merged_into_id` preenchido) na busca; o chamador segue a cadeia até o sobrevivente. */
  includeMerged?: boolean;
}

export interface IWorkerLookup {
  /**
   * E-mail NORMALIZADO (LOWER/BTRIM), só worker vivo, determinístico. `ambiguousCount > 1` = mais de uma candidata
   * casa: `getValue()` é null e o webhook registra a divergência — nunca escolhe uma. (O `findByEmail` exato é do login.)
   */
  findByEmailNormalized(email: string, opts?: LookupOpts): Promise<{ getValue(): { id: string } | null; isSuccess?: boolean; ambiguousCount?: number; ids?: string[] }>;
  /**
   * Telefone por CANDIDATOS (`generatePhoneCandidates`): casa com/sem o 9 do móvel; por padrão ignora worker merged/deletado.
   * `includeMerged` (só o webhook): inclui o cadastro FUNDIDO (o dono do e-mail/telefone pode estar só nele) e devolve
   * TODOS os ids casados em `ids`, para o chamador canonicalizar e deduplicar. Deletado continua fora.
   */
  findByPhoneCandidates(candidates: string[], opts?: LookupOpts): Promise<{ getValue(): { id: string } | null; ids?: string[] } | { isSuccess: boolean; getValue(): { id: string } | null; ids?: string[] }>;
  findByCuit(cuit: string): Promise<{ getValue(): { id: string } | null } | { isSuccess: boolean; getValue(): { id: string } | null }>;
  /** Mesma porta sobre outro pool (a conexão de uma transação já aberta). Ausente = não rebindável. */
  withPool?(pool: Pool): IWorkerLookup;
}

export interface IJobPostingLookup {
  /** Vaga viva pelo `_id` do prescreening (`job_postings.talentum_prescreening_id`, único entre vivas). */
  findByTalentumPrescreeningId(prescreeningId: string): Promise<{ id: string } | null>;
  /** Fallback por título: prefere a oficial; 2+ sem desempate oficial → null. */
  findByTitleILike(name: string): Promise<{ id: string } | null>;
  /** Mesma porta sobre outro pool (a conexão de uma transação já aberta). Ausente = não rebindável. */
  withPool?(pool: Pool): IJobPostingLookup;
}

/**
 * Aviso `CONFLITO_HUMANO` (spec 095 §3.4/§13.6): mudança manual do Talentum contra movimento humano nosso na mesma
 * candidatura. O default é o sino (`TalentumWebhookAlarmNotifier`, T-095-42), que escreve num SAVEPOINT do MESMO `client`: a falha
 * do sino não aborta a transação nem faz a linha da inbox virar FAILED. Só ids, sem PII.
 */
export interface IPrescreeningConflictNotifier {
  notify(client: PoolClient, conflict: { workerId: string; jobPostingId: string; talentumPrescreeningId: string }): Promise<void>;
}

export class ProcessPrescreeningEvent {
  private readonly questionsWriter: PrescreeningQuestionsWriter;

  constructor(
    private readonly prescreeningRepo: TalentumPrescreeningRepository,
    private readonly workerLookup: IWorkerLookup,
    private readonly jobPostingLookup: IJobPostingLookup,
    private readonly pool: Pool,
    private readonly pubsub: PubSubClient,
    private readonly conflictNotifier: IPrescreeningConflictNotifier = new TalentumWebhookAlarmNotifier(),
    private readonly deferEffect?: (effect: () => Promise<void>) => void,
  ) {
    this.questionsWriter = new PrescreeningQuestionsWriter(prescreeningRepo);
  }

  async execute(
    payload: PrescreeningEventInput,
    options?: ProcessPrescreeningEventOptions,
  ): Promise<ProcessPrescreeningEventResult> {
    if (options?.client) return this.bindTo(options.client, options.afterCommit).execute(payload, { environment: options.environment, dryRun: options.dryRun });

    const environment = options?.environment ?? 'production';
    const dryRun = options?.dryRun ?? false;

    const { workerId, emailAmbiguous } = await this.resolveOrCreateWorker(payload, dryRun);
    const job = await this.resolveJobPosting(payload.data.prescreening.id, payload.data.prescreening.name);
    const jobPostingId = job.id;

    if (dryRun) {
      return this.buildResult(payload.data.prescreening.id, payload.data.prescreening.id, workerId, jobPostingId, null);
    }

    // Mudança manual do Talentum = decisão humana (spec 095 §3.4). Lê o status JÁ gravado ANTES do upsert do espelho.
    const manual = detectManualChange(payload, await this.readStoredStatus(payload));

    const prescreening = await this.persistPrescreening(payload, workerId, job, environment, emailAmbiguous);

    // Spec 084 (F4/R6/F17): projeto de vaga DADA DE BAJA que ainda recebe candidato — a resposta fica GUARDADA (nada se
    // perde) e MARCADA, mas NÃO entra no Kanban de trabalho: sem WJA, sem encuadre, sem evento de funil (logo, sem
    // mensagem ao prestador). A baixa nunca apaga o histórico; só impede que a vaga volte a ser trabalhada.
    // O guard olha a vaga FINAL em que o card foi gravado (`prescreening.jobPostingId`: a dona depois do M2, ou a já
    // gravada que o título não sobrescreve) — NÃO a resolvida neste evento, que pode ser outra.
    if (prescreening.jobPostingId && (await vacancyIsDeBaja(this.pool, prescreening.jobPostingId))) {
      await this.pool.query(`UPDATE talentum_prescreenings SET held_for_baja = true WHERE id = $1`, [prescreening.id]);
      console.log(`${TAG} vaga em DE_BAJA → resposta guardada e marcada, fora do Kanban | prescreening=${prescreening.id}`);
      await this.questionsWriter.persist(prescreening.id, payload);
      return this.buildResult(prescreening.id, prescreening.talentumPrescreeningId, prescreening.workerId, prescreening.jobPostingId, 'SKIPPED_VACANCY_INACTIVE');
    }

    const cardOutcome = await this.syncFunnelAndEncuadre(prescreening, payload, manual);
    await this.questionsWriter.persist(prescreening.id, payload);

    return this.buildResult(prescreening.id, prescreening.talentumPrescreeningId, prescreening.workerId, prescreening.jobPostingId, cardOutcome);
  }

  /**
   * Mesma instância, mas TODO banco (repositório, lookups, helpers, transações próprias) na conexão `client`, sem 2ª
   * conexão do pool (T-095-30). Colaborador que não sabe se rebindar (dublê) fica como está.
   */
  private bindTo(client: PoolClient, deferEffect?: (effect: () => Promise<void>) => void): ProcessPrescreeningEvent {
    const pool = txBoundPool(client);
    return new ProcessPrescreeningEvent(
      this.prescreeningRepo.withPool(pool),
      this.workerLookup.withPool?.(pool) ?? this.workerLookup,
      this.jobPostingLookup.withPool?.(pool) ?? this.jobPostingLookup,
      pool,
      this.pubsub,
      this.conflictNotifier,
      deferEffect,
    );
  }

  /** `talentum_prescreenings.status` gravado antes deste evento (null se o card é novo). */
  private async readStoredStatus(payload: PrescreeningEventInput): Promise<string | null> {
    const r = await this.pool.query(
      `SELECT status FROM talentum_prescreenings WHERE talentum_prescreening_id = $1 AND talentum_profile_id = $2`,
      [payload.data.prescreening.id, payload.data.profile.id],
    );
    return (r.rows[0]?.status as string | undefined) ?? null;
  }

  // ── Worker resolution ────────────────────────────────────────────

  private async resolveOrCreateWorker(
    payload: PrescreeningEventInput,
    dryRun: boolean,
  ): Promise<{ workerId: string | null; emailAmbiguous: boolean }> {
    const { email, phoneNumber } = payload.data.profile;
    // PII: e-mail/telefone mascarados (maskEmailForLog/maskPhoneForLog); CUIL é documento —
    // nunca no log, nem mascarado (achado do gate, 11/09).
    console.log(`${TAG} resolveWorker | email=${maskEmailForLog(email)} | phone=${maskPhoneForLog(phoneNumber)}`);

    const { id: workerId, emailAmbiguous } = await this.resolveWorkerId(payload);
    if (workerId) {
      console.log(`${TAG} resolveWorker → found ${workerId}`);
      return { workerId, emailAmbiguous };
    }

    if (dryRun) {
      console.log(`${TAG} resolveWorker → NOT FOUND (dryRun, skip auto-create)`);
      return { workerId: null, emailAmbiguous };
    }

    // E-mail ambíguo (>1 worker vivo) e nem telefone nem CUIL acharam ninguém: NÃO cria nem escolhe — o auto-create ou
    // duplicaria a pessoa ou, na colisão, pegaria um dos candidatos. Fica sem worker; a divergência registra o caso.
    if (emailAmbiguous) {
      console.log(`${TAG} resolveWorker → e-mail ambíguo e sem acerto por telefone/CUIL: sem auto-create`);
      return { workerId: null, emailAmbiguous };
    }

    console.log(`${TAG} resolveWorker → NOT FOUND, auto-creating...`);
    const created = await this.autoCreateWorker(payload);
    console.log(`${TAG} resolveWorker → auto-created: ${created ?? 'FAILED'}`);
    // O alarme de worker não resolvido é UM só: a divergência WORKER_NULL (linha + reportError) em persistPrescreening.
    // O status HTTP da resposta ao Talentum NÃO muda.
    return { workerId: created, emailAmbiguous };
  }

  /**
   * Resolve o registro vivo da pessoa antes de escrever.
   *
   * Os lookups por e-mail/telefone/CUIL devolvem a linha crua de `workers`,
   * inclusive uma que já foi fundida em outra (`merged_into_id`). Escrever nela
   * fura a trava `UNIQUE (worker_id, job_posting_id)` — os dois IDs são da mesma
   * pessoa, mas a constraint só enxerga IDs — e o recrutamento vê a candidata
   * duas vezes na mesma vaga.
   *
   * Divergência deliberada do contrato de `resolveCanonicalWorkerId`, que
   * devolve `null` quando a cadeia não resolve (ciclo/corrupção) esperando que o
   * chamador se recuse a escrever: aqui `null` faria o fluxo cair no
   * `autoCreateWorker` e abrir um cadastro NOVO — mais uma duplicata da mesma
   * pessoa, pior que o bug que estamos consertando. Numa cadeia quebrada
   * mantemos o ID cru (o comportamento de hoje, que não regride) e alertamos.
   */
  private async toCanonical(workerId: string): Promise<string> {
    const canonical = await resolveCanonicalWorkerId(this.pool, workerId);

    if (!canonical) {
      // reportError, não console.error: escrever deliberadamente num cadastro
      // possivelmente morto é a exceção que precisa de alarme de verdade — um
      // log solto ninguém lê.
      reportError(
        new Error(
          `cadeia de merge não resolveu para worker=${workerId} ` +
            `(ciclo ou > ${MAX_MERGE_DEPTH} saltos); seguindo com o ID cru`,
        ),
        { source: 'ProcessTalentumPrescreening:toCanonical', workerId },
      );
      return workerId;
    }

    if (canonical !== workerId) {
      console.log(`${TAG} resolveWorker → ${workerId} está mergeado, usando canônico ${canonical}`);
    }

    return canonical;
  }

  private async resolveWorkerId(
    payload: PrescreeningEventInput,
  ): Promise<{ id: string | null; emailAmbiguous: boolean }> {
    const { email, phoneNumber, cuil } = payload.data.profile;

    // D111 (13/08): o e-mail/telefone do payload pode existir só num cadastro FUNDIDO; busca incluindo fundido
    // e segue a cadeia até o sobrevivente (regressão de 04/11: as queries filtravam fundido e o toCanonical nunca o via).
    const emailLookup = await this.workerLookup.findByEmailNormalized(email, { includeMerged: true });
    const emailIds = await this.liveCanonicalIds(emailLookup.ids ?? this.idsOf(emailLookup));
    // Ambíguo = 2+ sobreviventes DISTINTOS (dois fundidos no mesmo sobrevivente não são). Sem `ids`, vale o legado.
    const emailAmbiguous = emailIds.length > 1 || (emailLookup.ids === undefined && (emailLookup.ambiguousCount ?? 0) > 1);
    if (emailIds.length === 1) return { id: emailIds[0], emailAmbiguous };

    const phoneIds = await this.findCanonicalIdsByPhone(phoneNumber);
    if (phoneIds.length === 1) return { id: phoneIds[0], emailAmbiguous };
    if (phoneIds.length > 1) {
      // Telefone ambíguo = MESMO tratamento do e-mail ambíguo: divergência, sem CUIL e sem auto-create (o índice de
      // telefone normalizado não é único em prd: o INSERT passaria e nasceria duplicata). O `kind` da divergência tem
      // CHECK no banco (migration 565): reaproveita WORKER_EMAIL_AMBIGUOUS em vez de criar kind novo.
      console.log(`${TAG} resolveWorker → telefone casa ${phoneIds.length} cadastros vivos distintos: ambíguo, sem worker`);
      return { id: null, emailAmbiguous: true };
    }

    if (cuil) {
      const byCuil = this.extractId(await this.workerLookup.findByCuit(cuil));
      if (byCuil) return { id: await this.toCanonical(byCuil), emailAmbiguous };
    }

    return { id: null, emailAmbiguous };
  }

  private idsOf(lookup: { getValue(): { id: string } | null }): string[] {
    const id = this.extractId(lookup);
    return id ? [id] : [];
  }

  /** Ids casados (possivelmente fundidos) → sobreviventes VIVOS, sem repetição (regra única em `shared/database`). */
  private liveCanonicalIds(rawIds: string[]): Promise<string[]> {
    return resolveLiveCanonicalWorkerIds(this.pool, rawIds, (id) => this.toCanonical(id));
  }

  /**
   * O Talentum manda o celular argentino SEM o "9" (54 11…), o worker está gravado COM ele (549 11…).
   * Igualdade exata no telefone cru não casava (prd 04/11: 29 candidatas sem worker). Os candidatos
   * cobrem as formas históricas; `includeMerged` acha também o cadastro fundido (deletado fica fora).
   */
  private async findCanonicalIdsByPhone(phoneNumber: string): Promise<string[]> {
    const candidates = generatePhoneCandidates(phoneNumber);
    if (candidates.length === 0) return [];
    const lookup = await this.workerLookup.findByPhoneCandidates(candidates, { includeMerged: true });
    return this.liveCanonicalIds(lookup.ids ?? this.idsOf(lookup));
  }

  private async autoCreateWorker(payload: PrescreeningEventInput): Promise<string | null> {
    const created = await insertPrescreeningWorker(this.pool, payload.data.profile);
    if (created.kind === 'CREATED') return created.id;
    if (created.kind === 'COLLISION') {
      // Colisão: o cadastro já existe. Pode ser um registro já fundido em
      // outro — resolver o canônico antes de devolver, mesma razão do
      // `toCanonical` (ver `shared/database/canonicalWorker.ts`).
      // Só não-deletado (o fundido ENTRA: o índice único de e-mail/auth_uid também o enxerga), ORDER determinístico.
      const existing = await this.pool.query(
        `SELECT id FROM workers
          WHERE (auth_uid = $1 OR LOWER(email) = LOWER($2)) AND deleted_at IS NULL
          ORDER BY created_at, id LIMIT 10`,
        [`talentum_${payload.data.profile.id}`, payload.data.profile.email],
      );
      let ids = await this.liveCanonicalIds(existing.rows.map((r: { id: string }) => r.id));
      // Colisão no índice único de telefone: o dono está na forma com o 9 (o INSERT usa o normalizado).
      if (ids.length === 0) ids = await this.findCanonicalIdsByPhone(payload.data.profile.phoneNumber);
      if (ids.length > 1) {
        // 2+ sobreviventes distintos = ambíguo (não escolhe: fica sem worker).
        console.log(`${TAG} autoCreateWorker → colisão com >1 worker vivo: ambíguo, sem worker`);
        return null;
      }
      return ids[0] ?? null;
    }
    console.error(`${TAG} autoCreateWorker failed:`, created.message);
    return null;
  }

  // ── Job posting resolution ───────────────────────────────────────

  private async resolveJobPosting(prescreeningId: string, caseName: string): Promise<ResolvedJobPosting> {
    // PII (achado do gate, C3 do parecer do lex, 11/09): `caseName`/`searchTerm`
    // são texto livre do título do projeto no Talentum, não um id — MEDIDO em prd
    // (7d, textPayload local, nunca colado): 400/590 nomes NÃO batem o formato
    // exato "CASO N" (só 190 batem 100%); do lado do searchTerm, 522/590 extraem
    // "CASO N" como SUBSTRING (a regex abaixo já faz isso), e os 68 restantes
    // caem no fallback pro texto livre inteiro. Como nem todos batem, nunca se
    // loga o texto livre — só o "CASO N" extraído (`caseRef`) ou o marcador fixo
    // `<outro>` quando a extração falha, nos dois logs.
    // Achado #6 (spec 027) fechado, D422 (24/09/2026): religa ao parser
    // COMPARTILHADO (`parseCaseTitleReference`) em vez da regex própria — a
    // antiga (`/CASO\s+\d+/i`) exigia dígito logo após "CASO ", então "CASO
    // EN1041-…" não casava e caía inteiro no fallback de texto livre. O termo
    // de busca é remontado via `formatCaseNumberTitle` (não o texto cru do título)
    // porque é EXATAMENTE o prefixo que `formatCaseTitle` grava no título real da
    // vaga (`CASO EN1041-…` para nativo, `CASO 1041-…` para legado) — usar o
    // número cru aqui não bateria via ILIKE contra o título formatado.
    const { caseNumber } = parseCaseTitleReference(caseName);
    const searchTerm = formatCaseNumberTitle(caseNumber);
    const caseRef = searchTerm ?? '<outro>';
    console.log(`${TAG} resolveJobPosting | caseRef=${caseRef}`);
    try {
      // Resolução primária pelo `_id` do prescreening (payload `prescreening.id`): o título
      // `CASO N` é do PACIENTE e também casa rascunho/outra vaga do mesmo paciente.
      const byPrescreening = await this.jobPostingLookup.findByTalentumPrescreeningId(prescreeningId);
      if (byPrescreening) {
        console.log(`${TAG} resolveJobPosting → ${byPrescreening.id} (caminho=por_prescreening_id)`);
        return { id: byPrescreening.id, viaId: true };
      }
      let posting = await this.jobPostingLookup.findByTitleILike(searchTerm ?? caseName);
      // Achado CI #515 (24/09/2026): o título formatado (prefixo `EN` decidido pela FAIXA
      // numérica, não pelo texto real) não bate quando o título gravado ainda não segue
      // essa convenção (ex.: número sintético de teste, ou título legado nunca reescrito).
      // Fallback preserva o comportamento anterior a D422: procura pelo texto LIVRE inteiro.
      if (!posting && searchTerm != null) {
        posting = await this.jobPostingLookup.findByTitleILike(caseName);
      }
      const id = posting?.id ?? null;
      console.log(`${TAG} resolveJobPosting → ${id ?? 'NOT FOUND'} (caminho=${id ? 'por_titulo_unico' : 'nao_resolvido'}, caseRef=${caseRef})`);
      return { id, viaId: false };
    } catch {
      console.log(`${TAG} resolveJobPosting → ERROR (returning null)`);
      return { id: null, viaId: false };
    }
  }

  // ── Prescreening persistence ─────────────────────────────────────

  private async persistPrescreening(
    payload: PrescreeningEventInput,
    workerId: string | null,
    job: ResolvedJobPosting,
    environment: WebhookEnvironment,
    emailAmbiguous = false,
  ) {
    // For ANALYZED, store the statusLabel (QUALIFIED/NOT_QUALIFIED/IN_DOUBT/PENDING)
    // instead of the generic 'ANALYZED' subtype — more granular for Kanban tags.
    const effectiveStatus = mirrorStatusFor(payload.subtype, payload.data.response.statusLabel);

    console.log(`${TAG} persistPrescreening | extId=${payload.data.prescreening.id} | status=${effectiveStatus}`);

    // Card + divergência na MESMA transação: o espelho nunca fica gravado sem o registro do que não bateu.
    const client = await this.pool.connect();
    let prescreening;
    const divergences: Array<{ kind: TalentumDivergenceKind; jobPostingId: string | null; expectedJobPostingId: string | null }> = [];
    try {
      await client.query('BEGIN');
      const upserted = await this.prescreeningRepo.upsertPrescreening({
        talentumPrescreeningId: payload.data.prescreening.id,
        talentumProfileId:      payload.data.profile.id,
        workerId,
        jobPostingId:           job.id,
        jobPostingResolvedById: job.viaId,
        jobCaseName: payload.data.prescreening.name,
        status:      effectiveStatus,
        environment,
      }, client);
      prescreening = upserted.prescreening;

      // Trava de ordem (spec 095 §3.1): `prescreening.status` é o status FINAL gravado. Se difere do enviado,
      // o upsert segurou a regressão. Só ids e os dois enums, sem PII.
      if (prescreening.status != null && prescreening.status !== effectiveStatus) {
        logger.info({
          talentumPrescreeningId: payload.data.prescreening.id,
          talentumProfileId:      payload.data.profile.id,
          kept:                   prescreening.status,
          incoming:               effectiveStatus,
        }, 'talentum_status_regression_blocked');
      }

      divergences.push(...this.collectDivergences(workerId, job, upserted.previousJobPostingId ?? null, emailAmbiguous));
      for (const d of divergences) {
        await this.recordDivergence(client, payload, prescreening.id, workerId, d, environment);
      }
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }

    for (const d of divergences) {
      // BY_TITLE_ONLY é ruído esperado (vaga antiga sem id): só a linha na tabela, sem reporter.
      if (d.kind === 'JOB_POSTING_BY_TITLE_ONLY') continue;
      // Reporter oficial do projeto (Cloud Error Reporting). Só ids: sem telefone/e-mail/nome.
      reportError(divergenceError(d.kind), {
        source: 'ProcessTalentumPrescreening:divergence',
        kind: d.kind,
        // WORKER_NULL mantém o marcador histórico do log-based metric (jsonPayload.alert).
        ...(d.kind === 'WORKER_NULL' ? { alert: 'TALENTUM_WORKER_UNRESOLVED' } : {}),
        talentumPrescreeningId: payload.data.prescreening.id,
        talentumProfileId: payload.data.profile.id,
        workerId,
        jobPostingId: d.jobPostingId,
        expectedJobPostingId: d.expectedJobPostingId,
      });
    }
    console.log(`${TAG} persistPrescreening → id=${prescreening.id}`);
    return prescreening;
  }

  /**
   * O que NÃO bateu neste evento. `previous` = vaga gravada antes dele.
   * - worker/vaga null: o card fica sem vínculo (ou sem avanço de etapa);
   * - dona por id ≠ gravada: a dona venceu (M2) e a gravada foi trocada — o card antigo ainda pode estar na vaga errada;
   * - só título e ≠ gravada: a gravada foi MANTIDA (título não sobrescreve id), o título aponta outra vaga;
   * - só título (sem conflito): resolução frágil, não é a dona por id.
   */
  private collectDivergences(workerId: string | null, job: ResolvedJobPosting, previous: string | null, emailAmbiguous = false) {
    const out: Array<{ kind: TalentumDivergenceKind; jobPostingId: string | null; expectedJobPostingId: string | null }> = [];
    if (emailAmbiguous) out.push({ kind: 'WORKER_EMAIL_AMBIGUOUS', jobPostingId: job.id, expectedJobPostingId: null });
    if (!workerId) out.push({ kind: 'WORKER_NULL', jobPostingId: job.id, expectedJobPostingId: null });
    if (!job.id) {
      out.push({ kind: 'JOB_POSTING_NULL', jobPostingId: previous, expectedJobPostingId: null });
    } else if (job.viaId) {
      if (previous && previous !== job.id) {
        out.push({ kind: 'JOB_POSTING_REPOINTED_TO_OWNER', jobPostingId: previous, expectedJobPostingId: job.id });
      }
    } else if (previous && previous !== job.id) {
      out.push({ kind: 'JOB_POSTING_TITLE_DIFFERS_STORED', jobPostingId: previous, expectedJobPostingId: job.id });
    } else {
      out.push({ kind: 'JOB_POSTING_BY_TITLE_ONLY', jobPostingId: job.id, expectedJobPostingId: null });
    }
    return out;
  }

  /** SAVEPOINT: falha ao gravar a divergência não derruba o card (best-effort, mas nunca mudo: reportError). */
  private async recordDivergence(
    client: PoolClient,
    payload: PrescreeningEventInput,
    prescreeningRowId: string,
    workerId: string | null,
    d: { kind: TalentumDivergenceKind; jobPostingId: string | null; expectedJobPostingId: string | null },
    environment: WebhookEnvironment,
  ): Promise<void> {
    await client.query('SAVEPOINT talentum_divergence');
    try {
      await this.prescreeningRepo.insertDivergence({
        kind: d.kind,
        talentumPrescreeningId: payload.data.prescreening.id,
        talentumProfileId: payload.data.profile.id,
        prescreeningId: prescreeningRowId,
        workerId,
        jobPostingId: d.jobPostingId,
        expectedJobPostingId: d.expectedJobPostingId,
        environment,
      }, client);
      await client.query('RELEASE SAVEPOINT talentum_divergence');
    } catch (err) {
      await client.query('ROLLBACK TO SAVEPOINT talentum_divergence');
      reportError(err instanceof Error ? err : new Error(String(err)), {
        source: 'ProcessTalentumPrescreening:recordDivergence',
        kind: d.kind,
      });
    }
  }

  // ── Funnel stage sync + encuadre ─────────────────────────────────

  private async syncFunnelAndEncuadre(
    prescreening: { id: string; workerId: string | null; jobPostingId: string | null; talentumPrescreeningId: string; status?: string | null },
    payload: PrescreeningEventInput,
    manual: boolean,
  ): Promise<TalentumCardOutcome> {
    if (!prescreening.workerId || !prescreening.jobPostingId) {
      // O alarme (linha em talentum_webhook_divergences + reportError) já saiu em persistPrescreening.
      console.log(
        `${TAG} syncFunnel SKIPPED — sem worker/vaga: workerId=${prescreening.workerId}, ` +
        `jobPostingId=${prescreening.jobPostingId}, prescreeningId=${prescreening.id}`,
      );
      return 'SKIPPED_NO_WORKER_OR_JOB';
    }

    const funnelStage = this.deriveFunnelStage(payload);

    // Rótulo fora do mapeamento (STATUS_CHANGED, ou ANALYZED com label que não é veredito/EXPIRED; ex.: COMPLETED_NO_ANALYSIS,
    // "Entrevista"): o card não muda. ANALYZED sem label ou PENDING seguem o fluxo de sempre. Só ids e enums no log.
    const response = payload.data.response;
    if (funnelStage === 'ANALYZED' && (payload.subtype === 'STATUS_CHANGED' || (payload.subtype === 'ANALYZED' && response.statusLabel && response.statusLabel !== 'PENDING'))) {
      logger.warn({
        subtype: payload.subtype, statusLabel: response.statusLabel,
        talentumPrescreeningId: prescreening.talentumPrescreeningId, prescreeningId: prescreening.id,
      }, 'talentum_label_sem_mapeamento');
      return 'SKIPPED_UNMAPPED_LABEL';
    }

    // EXPIRED atrasado depois de um veredito (spec 095 §3.1/§3.4, T-095-11): a trava de ordem segurou o espelho no veredito
    // (`prescreening.status` é o FINAL gravado), então a candidatura também não é rejeitada por expiração.
    if (funnelStage === 'EXPIRED' && prescreening.status != null && prescreening.status !== 'EXPIRED') {
      console.log(`${TAG} syncFunnel SKIPPED — EXPIRED atrasado, o espelho manteve ${prescreening.status}: WJA/encuadre intactos | prescreeningId=${prescreening.id}`);
      return 'SKIPPED_LATE_EXPIRED';
    }

    // A última movimentação da candidatura decide se WJA/encuadre podem mudar (decisão 6; "manual não é revertido";
    // expiração não desfaz movimento humano nosso).
    const guard = await evaluateFunnelGuard(this.pool, prescreening.workerId, prescreening.jobPostingId, manual, funnelStage);
    if (guard === 'HUMAN_CONFLICT') {
      await this.notifyHumanConflict(prescreening.workerId, prescreening.jobPostingId, prescreening.talentumPrescreeningId);
      console.log(`${TAG} syncFunnel SKIPPED — mudança manual do Talentum × movimento humano nosso: só o espelho muda | prescreeningId=${prescreening.id}`);
      return 'SKIPPED_HUMAN_CONFLICT';
    }
    if (guard === 'AFTER_MANUAL' || guard === 'HUMAN_LAST') {
      console.log(`${TAG} syncFunnel SKIPPED — evento automático depois de movimentação humana (${guard}): só o espelho muda | prescreeningId=${prescreening.id}`);
      return guard === 'AFTER_MANUAL' ? 'SKIPPED_AFTER_MANUAL' : 'SKIPPED_HUMAN_LAST';
    }

    console.log(`${TAG} syncFunnel | subtype=${payload.subtype} | statusLabel=${payload.data.response.statusLabel ?? 'none'} → funnelStage=${funnelStage} | score=${payload.data.response.score ?? 0}`);

    await this.ensureEncuadre(prescreening.workerId, prescreening.jobPostingId, payload);

    if (funnelStage !== 'ANALYZED') {
      return this.upsertApplicationAndEmitEvent(
        prescreening.workerId,
        prescreening.jobPostingId,
        funnelStage,
        payload.data.response.score ?? 0,
        prescreening.id,
        manual,
      );
    }
    console.log(`${TAG} syncFunnel: skipped WJA upsert (ANALYZED without statusLabel)`);
    return 'SKIPPED_NO_VERDICT';
  }

  /**
   * Derives the internal funnel stage from a Talentum webhook payload.
   *
   * Migration 230 (2026-06-26): subtype='INITIATED' (Talentum) → 'PRE_SCREENING' (canônico interno).
   * O Zod do webhook NÃO foi alterado — Talentum continua enviando subtype='INITIATED'.
   * A conversão é INTERNA aqui, antes de qualquer persistência em worker_job_applications.
   */
  deriveFunnelStage(payload: PrescreeningEventInput): string {
    return deriveFunnelStage(payload.subtype, payload.data.response.statusLabel);
  }

  private async upsertApplicationAndEmitEvent(
    workerId: string,
    jobPostingId: string,
    funnelStage: string,
    matchScore: number,
    prescreeningId?: string,
    manual = false,
  ): Promise<TalentumCardOutcome> {
    // F3 (mig 191): NOT_QUALIFIED não existe mais no enum — converter pra REJECTED antes do upsert.
    const effectiveFunnelStage = toPersistedFunnelStage(funnelStage);

    let qualifiedEventId: string | null = null;
    let outcome: TalentumCardOutcome;
    const client = await this.pool.connect();

    try {
      await client.query('BEGIN');
      // Mudança manual: o ator vira `changed_by` na trilha (gatilho lê `app.current_uid`, LOCAL a esta transação).
      if (manual) await stampActorOnClient(client, { source: 'sync_import', id: PRESCREENING_MANUAL_ACTOR_ID });
      // Expiração: o gatilho da trilha (migration 478) lê o `reason_category` de `app.move_reason`, LOCAL a esta transação
      // (mesmo molde de `moveApplicationStage`). A transição NQ não carimba motivo; a expiração sim (TALENTUM_EXPIRED).
      if (funnelStage === 'EXPIRED') await client.query(`SELECT set_config('app.move_reason', $1, true)`, [PRESCREENING_EXPIRED_REASON]);

      const { previousStage, currentStage } = await this.prescreeningRepo.upsertWorkerJobApplicationFromTalentum(
        { workerId, jobPostingId, applicationFunnelStage: effectiveFunnelStage, matchScore },
        client,
      );
      console.log(`${TAG} WJA: ${previousStage ?? 'NEW'} → ${effectiveFunnelStage} | worker=${workerId} | job=${jobPostingId} | score=${matchScore}`);

      // Veredito positivo sobre um REJECTED que foi do próprio Talentum: o upsert acima manteve REJECTED (etapa não regride).
      // Desfaz ANTES do evento qualified: o previousStage do evento continua o do upsert (REJECTED ≠ QUALIFIED → emite, source talentum).
      const reverted = await revertAutoRejectionOnPositiveVerdict(client, workerId, jobPostingId, effectiveFunnelStage, previousStage, prescreeningId);
      if (reverted) {
        console.log(`${TAG} auto-reject REVERTED → WJA stage=${effectiveFunnelStage} | worker=${workerId} | job=${jobPostingId}`);
      }
      // `qualified` e o resultado saem da etapa FINAL do card, não da pedida: a precedência pode ter mantido uma mais alta (spec 111).
      const finalStage = reverted ? effectiveFunnelStage : currentStage;
      outcome = cardOutcomeOf(previousStage, finalStage, effectiveFunnelStage);
      qualifiedEventId = await this.handleQualifiedTransition(client, workerId, jobPostingId, finalStage, previousStage);
      // Passa o funnelStage ORIGINAL (NOT_QUALIFIED) para handleNotQualifiedTransition identificar a transição,
      // mas o upsert já gravou REJECTED — handleNotQualifiedTransition só cuida do encuadre + domain events agora.
      await this.handleNotQualifiedTransition(client, workerId, jobPostingId, funnelStage, previousStage, prescreeningId);
      if (await applyExpiredTransition(client, workerId, jobPostingId, funnelStage, previousStage, prescreeningId)) {
        console.log(`${TAG} EXPIRED auto-reject complete → WJA stage=REJECTED | worker=${workerId} | job=${jobPostingId}`);
      }

      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }

    await this.publishQualifiedEvent(qualifiedEventId);
    return outcome;
  }

  /** Aviso `CONFLITO_HUMANO` numa transação própria curta: o espelho já foi gravado; WJA/encuadre não mudam. */
  private async notifyHumanConflict(workerId: string, jobPostingId: string, talentumPrescreeningId: string): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await this.conflictNotifier.notify(client, { workerId, jobPostingId, talentumPrescreeningId });
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  private async handleQualifiedTransition(
    client: PoolClient, workerId: string, jobPostingId: string, funnelStage: string, previousStage: string | null,
  ): Promise<string | null> {
    if (funnelStage !== 'QUALIFIED' || previousStage === 'QUALIFIED') return null;

    const result = await client.query(
      `INSERT INTO domain_events (event, payload) VALUES ('funnel_stage.qualified', $1::jsonb) RETURNING id`,
      // `source` só MEDE quem disparou (webhook × arrasto humano no Kanban); lido por StageMessageHandler.
      [JSON.stringify({ workerId, jobPostingId, source: 'talentum' })],
    );
    const eventId = result.rows[0].id;
    console.log(`${TAG} QUALIFIED transition → domain_event id=${eventId}`);
    return eventId;
  }

  private async handleNotQualifiedTransition(
    client: PoolClient, workerId: string, jobPostingId: string, funnelStage: string, previousStage: string | null,
    prescreeningId?: string,
  ): Promise<void> {
    // Implementação única em talentumFunnel.ts (também usada pelo script de reconciliação).
    if (await applyNotQualifiedTransition(client, workerId, jobPostingId, funnelStage, previousStage, prescreeningId)) {
      console.log(`${TAG} NOT_QUALIFIED auto-reject complete → WJA stage=REJECTED | worker=${workerId} | job=${jobPostingId}`);
    }
  }

  private async publishQualifiedEvent(eventId: string | null): Promise<void> {
    if (!eventId) return;
    // Dentro da transação do processador o domain_event ainda não está commitado: publicar agora faria o consumidor
    // do Pub/Sub não achá-lo. O chamador roda o efeito depois do COMMIT (e o descarta se a linha desfizer).
    if (this.deferEffect) {
      this.deferEffect(() => this.publishNow(eventId));
      return;
    }
    await this.publishNow(eventId);
  }

  private async publishNow(eventId: string): Promise<void> {
    try {
      await this.pubsub.publish('talentum-prescreening-qualified', { eventId });
      console.log(`${TAG} Pub/Sub published talentum-prescreening-qualified eventId=${eventId}`);
    } catch (err) {
      console.error(`${TAG} Pub/Sub publish failed (safety net will retry):`, (err as Error)?.message ?? err);
    }
  }

  // ── Encuadre ─────────────────────────────────────────────────────

  private async ensureEncuadre(
    workerId: string,
    jobPostingId: string,
    payload: PrescreeningEventInput,
  ): Promise<void> {
    const phone = normalizePhoneAR(payload.data.profile.phoneNumber) || null;
    const workerName = `${payload.data.profile.firstName} ${payload.data.profile.lastName}`;
    const dedupHash = crypto.createHash('md5')
      .update(`talentum|${payload.data.prescreening.id}|${payload.data.profile.id}`)
      .digest('hex');

    // PII: nunca o nome — worker/job já são o id estável pra achar a pessoa no banco;
    // `hasName` só confirma que o campo veio preenchido do Talentum.
    console.log(`${TAG} ensureEncuadre | worker=${workerId} | job=${jobPostingId} | hasName=${Boolean(workerName.trim())}`);
    try {
      await this.pool.query(
        `INSERT INTO encuadres (worker_id, job_posting_id, worker_raw_name, worker_raw_phone, import_source_audit, dedup_hash)
         VALUES ($1, $2, $3, $4, 'Talentum', $5)
         ON CONFLICT (worker_id, job_posting_id) DO UPDATE SET
           worker_id = COALESCE(encuadres.worker_id, EXCLUDED.worker_id), updated_at = NOW()`,
        [workerId, jobPostingId, workerName, phone, dedupHash],
      );
      console.log(`${TAG} ensureEncuadre → done`);
    } catch (err) {
      const e = err instanceof Error ? err : new Error(String(err));
      reportError(e, { source: 'ProcessTalentumPrescreening:ensureEncuadre', workerId, jobPostingId });
    }
  }

  // ── Helpers ──────────────────────────────────────────────────────

  private extractId(
    result: { getValue(): { id: string } | null } | { isSuccess: boolean; getValue(): { id: string } | null },
  ): string | null {
    if ('isSuccess' in result && !result.isSuccess) return null;
    return result.getValue()?.id ?? null;
  }

  private buildResult(
    prescreeningId: string, talentumPrescreeningId: string, workerId: string | null, jobPostingId: string | null,
    cardOutcome: TalentumCardOutcome | null,
  ): ProcessPrescreeningEventResult {
    return {
      prescreeningId,
      talentumPrescreeningId,
      workerId,
      jobPostingId,
      resolved: { worker: workerId !== null, jobPosting: jobPostingId !== null },
      cardOutcome,
    };
  }
}
