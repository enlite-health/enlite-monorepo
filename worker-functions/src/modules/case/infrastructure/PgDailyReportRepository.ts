/**
 * PgDailyReportRepository — adapter Postgres da porta do informe da guarda (spec 092, F2).
 *
 * Uma transação por chamada de `run`, SEMPRE por `withActorContext` (conexão crua do pool chega sem contexto e a RLS derruba com 500 em prd).
 * A guarda do prestador vem da expansão do itinerário (`readWorkerWindow`, F-5/DC-10): nada de regra reescrita aqui.
 *
 * Relato (599): cifrado ANTES de abrir a transação (`encryptNarrative`, DC-20); o INSERT só grava o ciphertext (`narrative_encrypted`) e decifrado em `reportById` por `decryptNarrative`; o texto nunca é gravado em claro.
 * Privacidade: `narrative` e respostas só passam por parâmetro de query (nunca concatenadas) e NUNCA entram em mensagem de erro nem em log.
 * Erro de constraint do `pg` carrega a LINHA no `detail`: o único erro que sai daqui com significado é `DuplicateReportError` (23505);
 * qualquer outro sobe como está e o controller o reduz a `code`/`constraint` (`toSafeError`) antes de logar.
 */
import type { Pool, PoolClient } from 'pg';
import { DatabaseConnection } from '@shared/database/DatabaseConnection';
import { KMSEncryptionService, KMS_DECRYPT_CONCURRENCY_LIMIT } from '@shared/security/KMSEncryptionService';
import { mapWithConcurrency } from '@shared/async/mapWithConcurrency';
import { withActorContext } from '@shared/database/actorContext';
import { resolveWorkerByAuthUid } from '@shared/database/resolveWorkerByAuthUid';
import { readWorkerWindow } from './WorkerItineraryReader';
import {
  DuplicateReportError, NarrativeEncryptionError,
  type DailyReportPort, type DailyReportTx, type GuardOccurrence, type ProjectVersionRef, type SealedNarrative, type SealedOmOption, type SealedOmOptionsByItem, type ServiceFacts, type StoredReport,
} from '../application/ports/DailyReportPort';
import { layoutNameOf, objectivesLayoutFor, type TherapeuticCatalogSnapshotItem } from '../domain/TherapeuticProject';
import type { DiagnosisPlanSnapshot } from '../domain/TherapeuticDiagnosisPlan';
import { OM_OPTION_CODES, omItemKey, type OmOptionCode, type ScaleAnswer, type ActivityRow, type ObjectiveRow, type OmOption, type OmOptionsByItem,
  type ReportAnswer, type ReportContent, type Scale, type ScaleCatalog, type ScaleOption, type ScaleReason } from '../domain/DailyReport';

interface ItemRef { id: string }

/** Colunas do relato de uma linha de `daily_reports`: exatamente UMA é não nula (CHECK da 599). */
export interface NarrativeColumns { narrative: string | null; narrative_encrypted: string | null }

/**
 * ÚNICO caminho de decifra do relato (repositório e leitor do painel): coluna nova decifra pelo KMS; linha LEGADA (anterior à 599) está em claro.
 * Falha do KMS vira `NarrativeEncryptionError('decrypt')` (sem o texto, sem o ciphertext) — nunca o erro cru do KMS.
 */
export async function decryptNarrative(row: NarrativeColumns, kms: KMSEncryptionService): Promise<string> {
  if (row.narrative_encrypted === null) return row.narrative ?? '';
  try {
    return await kms.decrypt(row.narrative_encrypted);
  } catch {
    throw new NarrativeEncryptionError('decrypt');
  }
}

interface VersionRow {
  id: string;
  contracted_service_id: string;
  start_date: string;
  end_date: string;
  created_at: Date;
  annulled_at: Date | null;
  specific_objectives: TherapeuticCatalogSnapshotItem[];
  activities: TherapeuticCatalogSnapshotItem[];
  diagnosis_plans: DiagnosisPlanSnapshot[] | null;
}

const VERSION_COLUMNS = `id, contracted_service_id, to_char(start_date, 'YYYY-MM-DD') AS start_date, to_char(end_date, 'YYYY-MM-DD') AS end_date,
  created_at, annulled_at, specific_objectives, activities, diagnosis_plans`;

const uniqueIds = (items: readonly ItemRef[]): string[] => [...new Set(items.map((i) => i.id))];

/**
 * Objetivos e atividades do molde: a MESMA derivação que a API do PTI usa na leitura (DD-8, `objectivesLayoutFor`).
 * Formato por CID (`diagnosis_plans` não nulo) tem as listas planas `[]` (CHECK `ptp_formato_objetivos`): lê dos planos, uma vez por id.
 */
function planOf(r: VersionRow): { specificObjectives: readonly ItemRef[]; activities: readonly ItemRef[] } {
  return objectivesLayoutFor(layoutNameOf(r.diagnosis_plans))
    .project({ specificObjectives: r.specific_objectives, activities: r.activities, diagnosisPlans: r.diagnosis_plans });
}

function versionRefOf(r: VersionRow): ProjectVersionRef {
  const plan = planOf(r);
  return {
    id: r.id,
    contractedServiceId: r.contracted_service_id,
    startDate: r.start_date,
    endDate: r.end_date,
    createdAt: r.created_at.toISOString(),
    annulledAt: r.annulled_at ? r.annulled_at.toISOString() : null,
    objectiveIds: uniqueIds(plan.specificObjectives),
    activityIds: uniqueIds(plan.activities),
  };
}

interface AnswerDbRow {
  objective_id: string | null; activity_id: string | null; scale_code: string; option_code: string | null; count_value: number | null; reason_code: string | null;
  pick_ids: string[];
}

/** Leitura: o tipo da resposta vem da FORMA da linha (contagem = sem opção; OM = opção-pai reservada; senão botões). Tabela, não cadeia de if. */
const ANSWER_OF_ROW: ReadonlyArray<readonly [(r: AnswerDbRow) => boolean, (r: AnswerDbRow) => ScaleAnswer]> = [
  [(r) => r.option_code === null, (r) => ({ kind: 'count', value: r.count_value as number })],
  [(r) => (OM_OPTION_CODES as readonly string[]).includes(r.option_code as string),
    (r) => ({ kind: 'multi', optionCode: r.option_code as OmOptionCode, pickIds: r.pick_ids })],
  [() => true, (r) => ({ kind: 'choice', optionCode: r.option_code as string, reasonCode: r.reason_code })],
];

/** Escrita: colunas de `daily_report_answers` por tipo de resposta; `pickIds` vão para a tabela filha. */
const VALUE_COLUMNS: { [K in ScaleAnswer['kind']]: (a: Extract<ScaleAnswer, { kind: K }>) => { optionCode: string | null; countValue: number | null; reasonCode: string | null; pickIds: readonly string[] } } = {
  choice: (a) => ({ optionCode: a.optionCode, countValue: null, reasonCode: a.reasonCode, pickIds: [] }),
  count: (a) => ({ optionCode: null, countValue: a.value, reasonCode: null, pickIds: [] }),
  multi: (a) => ({ optionCode: a.optionCode, countValue: null, reasonCode: null, pickIds: a.pickIds }),
};

class PgDailyReportTx implements DailyReportTx {
  constructor(private readonly client: PoolClient, private readonly kms: KMSEncryptionService) {}

  async workerIdByUid(uid: string): Promise<string | null> {
    const row = await resolveWorkerByAuthUid(this.client, uid);
    return !row || row.status === 'DISABLED' ? null : row.id;
  }

  async guardsOf(workerId: string, today: string): Promise<GuardOccurrence[]> {
    const envelope = await readWorkerWindow(this.client, { workerId, today });
    if (envelope.items.length === 0) return [];
    const slots = await this.client.query<{ id: string; contracted_service_id: string }>(
      'SELECT id, contracted_service_id FROM patient_itinerary_slot WHERE id = ANY($1::uuid[])',
      [[...new Set(envelope.items.map((i) => i.slot_id))]],
    );
    const serviceOf = new Map(slots.rows.map((s) => [s.id, s.contracted_service_id]));
    return envelope.items.flatMap((i) => {
      const serviceId = serviceOf.get(i.slot_id);
      return serviceId ? [{ occurrenceId: i.occurrence_id, slotId: i.slot_id, serviceId, onDate: i.on_date, endsAt: new Date(i.ends_at) }] : [];
    });
  }

  async scaleCatalog(): Promise<ScaleCatalog> {
    const [scales, options, reasons] = await Promise.all([
      this.client.query<{ code: string; name_es: string; answered_by: 'AT' | 'CAREGIVER'; answer_kind: Scale['answerKind'] }>(
        'SELECT code, name_es, answered_by, answer_kind FROM daily_report_scales ORDER BY code'),
      this.client.query<{ scale_code: string; option_code: string; position: number; label_es: string; meaning_es: string; score: number | null; alert_kind: string | null; alert_text_es: string | null; asks_reason: boolean }>(
        'SELECT scale_code, option_code, position, label_es, meaning_es, score, alert_kind, alert_text_es, asks_reason FROM daily_report_scale_options ORDER BY scale_code, position'),
      this.client.query<{ scale_code: string; reason_code: string; position: number; label_es: string }>(
        'SELECT scale_code, reason_code, position, label_es FROM daily_report_scale_reasons ORDER BY scale_code, position'),
    ]);
    const catalog = new Map<string, Scale>();
    for (const s of scales.rows) catalog.set(s.code, { code: s.code, name: s.name_es, answeredBy: s.answered_by, answerKind: s.answer_kind, options: [], reasons: [] });
    for (const o of options.rows) {
      const option: ScaleOption = {
        code: o.option_code, position: o.position, label: o.label_es, meaning: o.meaning_es, score: o.score,
        alert: o.alert_kind && o.alert_text_es ? { kind: o.alert_kind, text: o.alert_text_es } : null, asksReason: o.asks_reason,
      };
      catalog.get(o.scale_code)?.options.push(option);
    }
    for (const r of reasons.rows) {
      const reason: ScaleReason = { code: r.reason_code, position: r.position, label: r.label_es };
      catalog.get(r.scale_code)?.reasons.push(reason);
    }
    return catalog;
  }

  async projectVersionsOfService(serviceId: string): Promise<ProjectVersionRef[]> {
    const res = await this.client.query<VersionRow>(`SELECT ${VERSION_COLUMNS} FROM patient_therapeutic_projects WHERE contracted_service_id = $1`, [serviceId]);
    return res.rows.map(versionRefOf);
  }

  async serviceFactsOf(serviceIds: readonly string[]): Promise<ReadonlyMap<string, ServiceFacts>> {
    const res = await this.client.query<ServiceFacts & { serviceId: string }>(
      `SELECT pcs.id AS "serviceId", pcs.patient_id AS "patientId", pcs.service_code AS "serviceCode",
              NULLIF(pcs.required_professions, '{}') AS "requiredProfessions", to_char(p.birth_date, 'YYYY-MM-DD') AS "birthDate"
         FROM patient_contracted_services pcs JOIN patients p ON p.id = pcs.patient_id
        WHERE pcs.id = ANY($1::uuid[])`,
      [[...new Set(serviceIds)]],
    );
    return new Map(res.rows.map(({ serviceId, ...facts }): [string, ServiceFacts] => [serviceId, facts]));
  }

  async projectVersionById(id: string): Promise<ProjectVersionRef | null> {
    const res = await this.client.query<VersionRow>(`SELECT ${VERSION_COLUMNS} FROM patient_therapeutic_projects WHERE id = $1`, [id]);
    return res.rows[0] ? versionRefOf(res.rows[0]) : null;
  }

  async catalogItems(objectiveIds: readonly string[], activityIds: readonly string[]): Promise<{ objectives: ObjectiveRow[]; activities: ActivityRow[] }> {
    const [o, a] = await Promise.all([
      this.client.query<{ id: string; label: string; daily_question: string | null; daily_scale_code: string | null }>(
        'SELECT id, label, daily_question, daily_scale_code FROM therapeutic_specific_objectives WHERE id = ANY($1::uuid[])', [[...objectiveIds]]),
      this.client.query<{ id: string; label: string; description: string | null; suggested_frequency: string | null; daily_scale_code: string | null }>(
        'SELECT id, label, description, suggested_frequency, daily_scale_code FROM therapeutic_activities WHERE id = ANY($1::uuid[])', [[...activityIds]]),
    ]);
    const objectives = new Map(o.rows.map((r): [string, ObjectiveRow] => [r.id, { id: r.id, title: r.label, question: r.daily_question, scaleCode: r.daily_scale_code }]));
    const activities = new Map(a.rows.map((r): [string, ActivityRow] => [r.id, { id: r.id, title: r.label, description: r.description, scaleCode: r.daily_scale_code, frequency: r.suggested_frequency }]));
    return {
      objectives: objectiveIds.flatMap((id) => objectives.get(id) ?? []),
      activities: activityIds.flatMap((id) => activities.get(id) ?? []),
    };
  }

  /** Lista da OM da versão (`therapeutic_project_om_options`, 601): leitor, nunca escritor (o escritor é `TherapeuticProjectOmSignalsStore`). Rótulo CIFRADO: quem abre é `openOmLabels`, fora da transação. */
  async omOptionsOf(ptiVersionId: string): Promise<SealedOmOptionsByItem> {
    const res = await this.client.query<{ id: string; objective_id: string | null; activity_id: string | null; position: number; label_encrypted: string }>(
      `SELECT id, objective_id, activity_id, position, label_encrypted FROM therapeutic_project_om_options WHERE pti_version_id = $1 ORDER BY position, id`,
      [ptiVersionId],
    );
    const byItem = new Map<string, SealedOmOption[]>();
    for (const r of res.rows) {
      const key = r.objective_id !== null ? omItemKey('objective', r.objective_id) : omItemKey('activity', r.activity_id as string);
      byItem.set(key, [...(byItem.get(key) ?? []), { id: r.id, position: r.position, labelEncrypted: r.label_encrypted }]);
    }
    return byItem;
  }

  async reportById(id: string): Promise<StoredReport | null> {
    const head = await this.client.query<{
      worker_id: string; slot_id: string; on_date: string; pti_version_id: string | null; narrative: string | null; narrative_encrypted: string | null;
      narrative_source: ReportContent['narrativeSource']; device_submitted_at: Date; app_version: string;
    }>(
      `SELECT worker_id, slot_id, to_char(on_date, 'YYYY-MM-DD') AS on_date, pti_version_id, narrative, narrative_encrypted, narrative_source, device_submitted_at, app_version
         FROM daily_reports WHERE id = $1`,
      [id],
    );
    const r = head.rows[0];
    if (!r) return null;
    const rows = await this.client.query<AnswerDbRow>(
      `SELECT a.objective_id, a.activity_id, a.scale_code, a.option_code, a.count_value, a.reason_code,
              COALESCE(array_agg(p.om_option_id::text ORDER BY p.om_option_id) FILTER (WHERE p.om_option_id IS NOT NULL), '{}') AS pick_ids
         FROM daily_report_answers a LEFT JOIN daily_report_answer_picks p ON p.answer_id = a.answer_id
        WHERE a.report_id = $1
        GROUP BY a.answer_id, a.objective_id, a.activity_id, a.scale_code, a.option_code, a.count_value, a.reason_code`,
      [id],
    );
    const answers: ReportAnswer[] = rows.rows.map((a) => ({
      itemKind: a.objective_id ? 'objective' : 'activity',
      itemId: (a.objective_id ?? a.activity_id) as string,
      scaleCode: a.scale_code,
      answer: (ANSWER_OF_ROW.find(([matches]) => matches(a)) as readonly [unknown, (r: AnswerDbRow) => ScaleAnswer])[1](a),
    }));
    return {
      workerId: r.worker_id, slotId: r.slot_id, onDate: r.on_date, ptiVersionId: r.pti_version_id, narrative: { plain: r.narrative, encrypted: r.narrative_encrypted },
      narrativeSource: r.narrative_source, deviceSubmittedAt: r.device_submitted_at, appVersion: r.app_version, answers,
    };
  }

  async reportIdOfGuard(workerId: string, slotId: string, onDate: string): Promise<string | null> {
    const res = await this.client.query<{ id: string }>('SELECT id FROM daily_reports WHERE worker_id = $1 AND slot_id = $2 AND on_date = $3::date', [workerId, slotId, onDate]);
    return res.rows[0]?.id ?? null;
  }

  async insertReport(id: string, c: ReportContent, narrativeEncrypted: string): Promise<void> {
    try {
      await this.client.query(
        `INSERT INTO daily_reports (id, worker_id, slot_id, on_date, pti_version_id, narrative_encrypted, narrative_source, device_submitted_at, app_version)
         VALUES ($1, $2, $3, $4::date, $5, $6, $7, $8, $9)`,
        [id, c.workerId, c.slotId, c.onDate, c.ptiVersionId, narrativeEncrypted, c.narrativeSource, c.deviceSubmittedAt, c.appVersion],
      );
      // MESMA transação (o `client` da `withActorContext`): o pai e as picks entram juntos ou nada entra. Sem COALESCE, sem DELETE+INSERT.
      for (const a of c.answers) {
        const col = VALUE_COLUMNS[a.answer.kind](a.answer as never);
        const inserted = await this.client.query<{ answer_id: string }>(
          `INSERT INTO daily_report_answers (report_id, objective_id, activity_id, scale_code, option_code, count_value, reason_code)
           VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING answer_id`,
          [id, a.itemKind === 'objective' ? a.itemId : null, a.itemKind === 'activity' ? a.itemId : null, a.scaleCode, col.optionCode, col.countValue, col.reasonCode],
        );
        if (col.pickIds.length > 0) {
          await this.client.query(
            `INSERT INTO daily_report_answer_picks (answer_id, om_option_id) SELECT $1, unnest($2::uuid[])`,
            [inserted.rows[0].answer_id, [...col.pickIds]],
          );
        }
      }
    } catch (err) {
      if ((err as { code?: string }).code === '23505') throw new DuplicateReportError();
      throw err;
    }
  }
}

export class PgDailyReportRepository implements DailyReportPort {
  private poolMemo?: Pool;

  constructor(pool?: Pool, private readonly kms: KMSEncryptionService = new KMSEncryptionService()) {
    this.poolMemo = pool;
  }

  private get pool(): Pool {
    this.poolMemo ??= DatabaseConnection.getInstance().getPool();
    return this.poolMemo;
  }

  /** `encrypt` ×1 por informe, FORA da transação (DC-20). `null` (entrada vazia) ou falha do KMS → `NarrativeEncryptionError`: o texto NUNCA vai em claro como plano B. */
  async encryptNarrative(narrative: string): Promise<string> {
    let encrypted: string | null;
    try {
      encrypted = await this.kms.encrypt(narrative);
    } catch {
      throw new NarrativeEncryptionError('encrypt');
    }
    if (encrypted === null) throw new NarrativeEncryptionError('encrypt');
    return encrypted;
  }

  /** `decrypt` do relato lido por `reportById`, FORA da transação (DC-20). Um só caminho: `decryptNarrative`. */
  openNarrative(sealed: SealedNarrative): Promise<string> {
    return decryptNarrative({ narrative: sealed.plain, narrative_encrypted: sealed.encrypted }, this.kms);
  }

  /** `decrypt` dos rótulos da lista da OM, FORA da transação, com o teto de concorrência. Falha do KMS → `NarrativeEncryptionError('decrypt')`, sem o rótulo. */
  async openOmLabels(sealed: SealedOmOptionsByItem): Promise<OmOptionsByItem> {
    const flat = [...sealed].flatMap(([key, options]) => options.map((o) => ({ key, o })));
    const labels = await mapWithConcurrency(flat, KMS_DECRYPT_CONCURRENCY_LIMIT, async ({ o }) => {
      try {
        return await this.kms.decrypt(o.labelEncrypted);
      } catch {
        throw new NarrativeEncryptionError('decrypt');
      }
    });
    const byItem = new Map<string, OmOption[]>();
    flat.forEach(({ key, o }, i) => byItem.set(key, [...(byItem.get(key) ?? []), { id: o.id, position: o.position, label: labels[i] }]));
    return byItem;
  }

  run<T>(work: (tx: DailyReportTx) => Promise<T>): Promise<T> {
    return withActorContext(this.pool, (client) => work(new PgDailyReportTx(client, this.kms)));
  }
}
