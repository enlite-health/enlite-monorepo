import { Request, Response } from 'express';
import { Pool } from 'pg';
import { DatabaseConnection } from '@shared/database/DatabaseConnection';
import {
  buildListVacanciesQuery,
  loadStageCounts,
  loadVacancyActivity,
  PatientStatusFilterForbiddenError,
  VacancySemaphoreFilterError,
  VacancyLifecycleFilterError,
  VacancyListRow,
} from './vacancyListHelpers';
import { buildVacancyListItem, parseVacancySort, sortVacancyItems } from './vacancyListSort';
import { SortParamError } from '@shared/utils/parseSort';
import { normalizeSchedule } from '../../infrastructure/scheduleNormalizer';
import { resolveScheduleText } from '../../infrastructure/formatScheduleToText';
import { computeScheduleWeeklyHours, hasStructuredSchedule } from '../../domain/scheduleHours';
import { SOURCE_LOCKED_FIELDS } from './vacancyCrudHelpers';
import { AdminVacancyDetailSchema } from '../schemas/AdminVacancyDetailSchema';
import { reportError } from '@shared/logging';
import { excludeDisabledWorkersSql } from '@shared/database/activeWorkerFilter';
import { sameRealmAsVacancySql, excludeTestVacancySql } from '@shared/database/testRealmSql';
import { resolveCountriesOrRespond } from '@modules/identity';
import { cellsOfRequest, projectWorkerFields, ProjecaoSemDecryptorError } from '@modules/identity/permissions';
import { canReadPatientStatus, canSearchVacanciesByPatientName, projectPatientInVacancy } from '../../application/patientInVacancyProjection';
import { cicloDeVidaSql } from '../../domain/vacancyLifecycle';
import { vagaPublicavelSql } from '../../domain/vacancyPublication';
import { loadVacancyPatientDiagnoses } from '../../application/vacancyPatientDiagnoses';
import { PatientDiagnosisService } from '@modules/diagnosis/application/PatientDiagnosisService';
import { PostgresPatientDiagnosisRepository } from '@modules/diagnosis/infrastructure/PostgresPatientDiagnosisRepository';
import { DiagnosisSource } from '@modules/diagnosis/domain/DiagnosisSource';
import { createTerminologyPort } from '@modules/terminology/infrastructure/TerminologyPortFactory';
import { readVacancyApplicability } from '../../infrastructure/vacancyApplicabilityReader';
import { applyEffectiveAgeRange } from '@modules/case/domain/ProviderAgeBandMapping';
import { vacancyEffectiveColumnsSql, vacancyEffectiveGroupBySql, vacancyEffectiveJoinSql } from '@shared/sql/vacancyEffectiveFieldsSql';

/**
 * Decryptor da rota `GET /vacancies/:id`: os campos de prestador aqui já vêm em
 * TEXTO CLARO do SQL, então nenhum ramo da projeção tem cifra para abrir. Se
 * este `decrypt` for chamado, é porque alguém passou um campo `*Encrypted` para
 * a projeção sem trazer o KMS de verdade — e aí falhar alto é o certo, não
 * devolver string vazia em silêncio.
 */
const SEM_KMS = {
  async decrypt(): Promise<string> {
    // Sentinela, não `Error` cru: o `abrir()` da projeção engole exceção de
    // runtime de propósito (oscilação de KMS não derruba o Kanban), e um
    // `Error` comum virava `null` em silêncio — a promessa "falhar alto" deste
    // bloco era letra morta. Achado ALTO do gate `revisao-pr`.
    throw new ProjecaoSemDecryptorError('VacanciesController: esta rota não descriptografa — campo cifrado chegou à projeção');
  },
};

/**
 * VacanciesController
 *
 * Core read-only endpoints for the AdminVacanciesPage.
 *
 * Write endpoints (create/update/delete) → VacancyCrudController
 * Match/enrichment/encuadre endpoints   → VacancyMatchController
 * Talentum/prescreening endpoints        → VacancyTalentumController
 * Auxiliary read endpoints               → VacanciesAuxController
 *   (in-progress, by-address, pending-address-review, filter-options)
 */

export class VacanciesController {
  private db: Pool;
  /**
   * Mesmo desenho C7 de `AdminPatientsController`: construído SOB DEMANDA, nunca no construtor —
   * `createTerminologyPort` lança síncrono quando `TERMINOLOGY_ADAPTER` é inválido, e isso não pode
   * derrubar `new VacanciesController()` no boot por causa de uma env var que só a busca de
   * diagnóstico usa.
   */
  private readonly diagnosisServiceOverride: PatientDiagnosisService | undefined;
  private diagnosisServiceMemo: PatientDiagnosisService | undefined;

  constructor(diagnosisService?: PatientDiagnosisService) {
    this.db = DatabaseConnection.getInstance().getPool();
    this.diagnosisServiceOverride = diagnosisService;
  }

  private getDiagnosisService(): PatientDiagnosisService {
    if (this.diagnosisServiceOverride) return this.diagnosisServiceOverride;
    this.diagnosisServiceMemo ??= new PatientDiagnosisService(
      createTerminologyPort(process.env),
      new PostgresPatientDiagnosisRepository(DiagnosisSource.PANEL),
    );
    return this.diagnosisServiceMemo;
  }

  async listVacancies(req: Request, res: Response): Promise<void> {
    const countries = await resolveCountriesOrRespond(this.db, res, undefined, 'VacanciesController:listVacancies');
    if (!countries) return;
    try {
      const {
        search, case: caseCode, status, lifecycle, patient_status: patientStatus, include_baja, talentum_manual, semaphore,
        worker_type, state, city, required_sex,
        days, time_from, time_to,
        limit = '20', offset = '0',
      } = req.query;
      const sort = parseVacancySort(req.query);

      // D286 fase 2: nome do paciente na lista segue `patient_identity:read` — inclusive na BUSCA.
      const cellsDaLista = cellsOfRequest(req);
      const { baseQuery, params, paramIndex } = buildListVacanciesQuery({
        countries,
        search, caseCode, status, lifecycle, patientStatus,
        includeBaja: include_baja,
        talentumManual: talentum_manual,
        semaphore,
        workerType: worker_type,
        state,
        city,
        requiredSex: required_sex,
        days,
        timeFrom: time_from,
        timeTo: time_to,
        limit: limit as string,
        offset: offset as string,
      }, { searchByPatientName: canSearchVacanciesByPatientName(cellsDaLista), canFilterByPatientStatus: canReadPatientStatus(cellsDaLista) });

      const countQuery = `SELECT COUNT(*) as total FROM (${baseQuery}) as count_query`;
      const countResult = await this.db.query(countQuery, params);
      const total = parseInt(countResult.rows[0]?.total || '0');

      const parsedLimit = parseInt(limit as string);
      const parsedOffset = parseInt(offset as string);

      // Sem `sort`: caminho de sempre (created_at DESC, desempate por id) paginado no SQL.
      // Com `sort`: as colunas ordenáveis são calculadas depois do SQL, então carrega TODAS as
      // vagas filtradas, ordena em memória sobre o payload e só então pagina (spec 046 F3).
      const finalQuery = sort
        ? baseQuery + ` ORDER BY jp.created_at DESC, jp.id ASC`
        : baseQuery +
          ` ORDER BY jp.created_at DESC, jp.id ASC` +
          ` LIMIT $${paramIndex} OFFSET $${paramIndex + 1}`;
      if (!sort) params.push(parsedLimit, parsedOffset);

      const result = await this.db.query(finalQuery, params);
      const ids = (result.rows as VacancyListRow[]).map((r) => r.id);
      const [stageCounts, activity] = await Promise.all([
        loadStageCounts(this.db, ids),
        loadVacancyActivity(this.db, ids),
      ]);
      const items = (result.rows as VacancyListRow[]).map((r) =>
        buildVacancyListItem(r, cellsDaLista, stageCounts.get(r.id), activity.get(r.id)));
      const vacancies = sort
        ? sortVacancyItems(items, sort).slice(parsedOffset, parsedOffset + parsedLimit)
        : items;

      res.status(200).json({
        success: true,
        data: vacancies,
        total,
        limit: parsedLimit,
        offset: parsedOffset,
      });
    } catch (error: unknown) {
      if (error instanceof SortParamError) {
        res.status(400).json({ success: false, error: error.message });
        return;
      }
      if (error instanceof VacancySemaphoreFilterError) {
        res.status(400).json({ success: false, code: error.code, error: error.messages['pt-BR'], messages: error.messages });
        return;
      }
      if (error instanceof VacancyLifecycleFilterError) {
        res.status(400).json({ success: false, code: error.code, error: error.messages['pt-BR'], messages: error.messages });
        return;
      }
      if (error instanceof PatientStatusFilterForbiddenError) {
        res.status(403).json({ success: false, error: 'Forbidden', details: { field: error.field, cell: error.cell } });
        return;
      }
      const msg = error instanceof Error ? error.message : String(error);
      reportError(
        error instanceof Error ? error : new Error(msg),
        { source: 'VacanciesController:listVacancies' },
      );
      res.status(500).json({ success: false, error: 'Failed to list vacancies', details: msg });
    }
  }

  async getVacanciesStats(req: Request, res: Response): Promise<void> {
    const countries = await resolveCountriesOrRespond(this.db, res, undefined, 'VacanciesController:getVacanciesStats');
    if (!countries) return;
    try {
      // P7 (semaforo-da-vaga F4): "aberta" = publicável, pelo dono (`vacancyPublication.ts`), como o feed e o painel de gestão.
      // tempo_medio_fechamento: semântica legada, fora do escopo (LISTA) — segue `status NOT IN (abertas)` como em origin/main.
      const publicavel = vagaPublicavelSql('jp', 'p');
      const result = await this.db.query(`
        SELECT
          COUNT(*) FILTER (
            WHERE jp.search_start_date IS NOT NULL
              AND EXTRACT(DAY FROM NOW() - jp.search_start_date) > 7
              AND ${publicavel}
          ) as mais_7_dias,
          COUNT(*) FILTER (
            WHERE jp.search_start_date IS NOT NULL
              AND EXTRACT(DAY FROM NOW() - jp.search_start_date) > 24
              AND ${publicavel}
          ) as mais_24_dias,
          COUNT(DISTINCT jp.id) FILTER (
            WHERE EXISTS (
              SELECT 1 FROM encuadres e WHERE e.job_posting_id = jp.id
            )
          ) as em_selecao,
          COUNT(*) FILTER (
            WHERE ${publicavel}
          ) as total_vacantes,
          AVG(
            CASE
              WHEN jp.search_start_date IS NOT NULL
                AND jp.status NOT IN ('SEARCHING','SEARCHING_REPLACEMENT','RAPID_RESPONSE')
              THEN EXTRACT(EPOCH FROM (jp.updated_at - jp.search_start_date)) / 3600
              ELSE NULL
            END
          ) as tempo_medio_fechamento
        FROM job_postings jp
        LEFT JOIN patients p ON p.id = jp.patient_id
        WHERE jp.case_number IS NOT NULL AND jp.deleted_at IS NULL AND ${excludeTestVacancySql('jp')}
      AND jp.country = ANY($1::bpchar[])`, [countries]);

      const stats = result.rows[0];
      const formattedStats = [
        { label: '+7 dias',     value: stats.mais_7_dias?.toString() || '0',  icon: 'clock' as const },
        { label: '+24 dias',    value: stats.mais_24_dias?.toString() || '0', icon: 'clock' as const },
        { label: 'Em seleção',  value: stats.em_selecao?.toString() || '0',   icon: 'user-check' as const },
        {
          label: 'Total de Vacantes',
          value: stats.tempo_medio_fechamento
            ? `${Math.round(parseFloat(stats.tempo_medio_fechamento))}h`
            : '0h',
          icon: 'user-search' as const,
        },
      ];

      res.status(200).json({ success: true, data: formattedStats });
    } catch (error: unknown) {
      const msg = error instanceof Error ? error.message : String(error);
      reportError(
        error instanceof Error ? error : new Error(msg),
        { source: 'VacanciesController:getVacanciesStats' },
      );
      res.status(500).json({ success: false, error: 'Failed to fetch vacancies stats', details: msg });
    }
  }

  /**
   * `GET /api/admin/vacancies/:id`
   *
   * ⚠️ A query PRINCIPAL desta rota continua sem tocar diagnóstico (C1 do veredito do `lex`):
   * texto clínico livre não entra no `SELECT` de `job_postings`/`patients`. Guarda de regressão em
   * `__tests__/diagnosticoForaDaVaga.test.ts`, que assere a QUERY — não a resposta, porque apagar o
   * campo depois do `SELECT` é esconder da tela.
   *
   * O CID-11 estruturado (`diagnoses[]`/`diagnosesUnavailable`) chega por uma SEGUNDA chamada,
   * separada — `loadVacancyPatientDiagnoses` → `PatientDiagnosisService` — sob `patient_clinical:read`
   * (a MESMA célula que já governa `dependency_level` aqui, `patientInVacancyProjection.ts`). Nunca
   * copiado para `job_postings`: lido na hora, a cada abertura da vaga.
   *
   * Os encuadres embutidos passam por `projectWorkerFields` (F2/C3): nome e
   * telefone do prestador saem daqui em texto claro do `json_agg`, então a prova
   * desta rota é a fronteira, e não o espião no KMS.
   */
  async getVacancyById(req: Request, res: Response): Promise<void> {
    try {
      const { id } = req.params;
      const result = await this.db.query(`
        SELECT
          ${vacancyEffectiveColumnsSql('jp')},
          jp.closes_at as closed_at,
          p.first_name as patient_first_name,
          p.last_name as patient_last_name,
          -- estado-automatico-do-paciente F2 (D3/E6): estado do paciente por JOIN, na hora (nunca coluna cópia); projetado
          -- sob o container patient. O ciclo de vida sai da tabela do dono, em SQL gerado dela.
          p.status as patient_status,
          ${cicloDeVidaSql('jp')} as lifecycle,
          COALESCE(pa.neighborhood, p.zone_neighborhood) as patient_zone,
          p.dependency_level as dependency_level,
          -- ATENCAO: a coluna clinica livre de patients NAO entra neste SELECT
          -- (C1 do veredito do lex). Ela saia sob vacancy:read -- a celula de quem
          -- opera a vaga, que toda recrutadora tem. Nao foi movida para tras de
          -- outra celula: foi TIRADA, porque o dado nao e necessario para operar a
          -- vaga (o requisito de perfil vem de required_professions,
          -- worker_attributes e da descricao). Quem precisar do quadro clinico le
          -- no cadastro do paciente, que tem guarda propria.
          -- (O ponteiro para a guarda mora no JSDoc do metodo, nao aqui: comentario
          -- de SQL viaja DENTRO da query, e ate o NOME do arquivo de teste casaria
          -- a regex clinica da guarda -- D182.)
          p.service_type,
          -- F3 (vaga-le-do-servico): avisos ABERTOS de "o serviço mudou com a vaga publicada". Mesma query (sessão com
          -- identidade); sem aviso = '[]'. Só campo e instante, nunca valor.
          COALESCE(
            (SELECT json_agg(json_build_object('field', n.field, 'changed_at', n.changed_at) ORDER BY n.changed_at, n.field)
               FROM vacancy_source_change_notices n
              WHERE n.job_posting_id = jp.id AND n.acknowledged_at IS NULL),
            '[]'::json
          ) as source_change_notices,
          COALESCE(pa.city, p.city_locality) as patient_city,
          COALESCE(pa.neighborhood, p.zone_neighborhood) as patient_neighborhood,
          pa.address_formatted as patient_address_formatted,
          pa.address_raw as patient_address_raw,
          json_agg(
            DISTINCT jsonb_build_object(
              'id', e.id,
              'worker_name', e.worker_raw_name,
              'worker_phone', COALESCE(w.phone, e.worker_raw_phone),
              'interview_date', e.interview_date,
              'resultado', e.resultado,
              'attended', e.attended,
              'rejection_reason_category', e.rejection_reason_category,
              'rejection_reason', e.rejection_reason
            )
          ) FILTER (WHERE e.id IS NOT NULL AND ${excludeDisabledWorkersSql('w')} AND ${sameRealmAsVacancySql('e.worker_id', 'jp.id')}) as encuadres,
          json_agg(
            DISTINCT jsonb_build_object(
              'channel', pub.channel,
              'published_at', pub.published_at,
              'recruiter', pub.recruiter_name
            )
          ) FILTER (WHERE pub.id IS NOT NULL) as publications
        FROM job_postings jp
        ${vacancyEffectiveJoinSql('jp')}
        LEFT JOIN patients p ON jp.patient_id = p.id
        LEFT JOIN patient_addresses pa ON jp.patient_address_id = pa.id
        LEFT JOIN encuadres e ON jp.id = e.job_posting_id
        LEFT JOIN workers w ON e.worker_id = w.id
        LEFT JOIN publications pub ON jp.id = pub.job_posting_id
        WHERE jp.id = $1 AND jp.deleted_at IS NULL
        GROUP BY jp.id, p.id, pa.id, ${vacancyEffectiveGroupBySql()}
      `, [id]);

      if (result.rows.length === 0) {
        res.status(404).json({ success: false, error: 'Vacancy not found' });
        return;
      }

      const row = applyEffectiveAgeRange(result.rows[0]);

      // F2/C3 — os encuadres embutidos carregam NOME e TELEFONE do prestador
      // sob `vacancy:read`. Aqui não há KMS a economizar: `e.worker_raw_name` e
      // `COALESCE(w.phone, e.worker_raw_phone)` já saem do SQL em texto claro.
      // Logo a prova desta rota NÃO é o espião com 0 chamadas — é a fronteira:
      // o nome não pode aparecer em NENHUM lugar do corpo da resposta.
      // `cells === null` = engine não decidiu → devolve como antes (D113).
      const cells = cellsOfRequest(req);
      const encuadresBrutos = Array.isArray(row.encuadres) ? row.encuadres : null;
      const encuadres = encuadresBrutos
        ? await Promise.all(
            encuadresBrutos.map(async (e: Record<string, unknown>) => {
              const visivel = await projectWorkerFields(
                cells,
                {
                  rawName: (e.worker_name as string | null) ?? null,
                  phone: (e.worker_phone as string | null) ?? null,
                },
                SEM_KMS,
              );
              return {
                ...e,
                worker_name: visivel.name ?? null,
                worker_phone: visivel.phone ?? null,
              };
            }),
          )
        : row.encuadres;

      // F3/fase-1 (`completar-vacante-em-rascunho`): `locked_fields` é
      // SOURCE_LOCKED_FIELDS quando a vaga nasceu de um serviço contratado
      // (`contracted_service_id IS NOT NULL`) — mesmo rascunho ou publicada.
      // `[]` quando a vaga não tem origem (criada direto por `POST /vacancies`).
      const lockedFields = row.contracted_service_id != null ? [...SOURCE_LOCKED_FIELDS] : [];

      // D286 fase 2: nome, endereço (com zona/cidade/bairro) e nível de dependência do PACIENTE
      // seguem a célula do paciente (identidade, endereço, clínica), não a da vaga — a mesma chave
      // que vale na ficha dele e no mapa (`lex` fase 2, P3 e condição 7).
      //
      // CID-11 estruturado: SEGUNDA chamada, fora da query principal (ver JSDoc do método acima).
      // `patient_id` vem de `jp.*` — não da tabela `patients` (a allow-list de `p.` desta rota
      // não muda). Vaga sem paciente vinculado → `[]`, nunca indisponível.
      const { diagnoses, diagnosesUnavailable } = await loadVacancyPatientDiagnoses(
        this.getDiagnosisService(),
        (row.patient_id as string | null | undefined) ?? null,
        cells,
        'VacanciesController:getVacancyById:diagnoses',
      );

      // 056 T4.3: `weekly_hours` é DERIVADO do horário efetivo (o do serviço, com `durationMinutes`)
      // quando há schedule estruturado; a vaga legada sem schedule segue com a coluna (sem outra fonte).
      // `authorized_period` não sai da API (⚑15: fica no banco).
      const { authorized_period: _authorizedPeriod, ...rowWithoutAuthorizedPeriod } = row;
      const weeklyHours = hasStructuredSchedule(row.schedule)
        ? Math.round(computeScheduleWeeklyHours(row.schedule) * 100) / 100
        : row.weekly_hours;

      const normalized = projectPatientInVacancy({
        ...rowWithoutAuthorizedPeriod,
        weekly_hours: weeklyHours,
        encuadres,
        schedule: normalizeSchedule(row.schedule),
        schedule_days_hours: resolveScheduleText(row.schedule, row.schedule_days_hours),
        locked_fields: lockedFields,
        diagnoses,
        diagnosesUnavailable,
        applicability: await readVacancyApplicability(this.db, id),
      }, cells);

      // Observe-only contract check: log shape drift without breaking requests.
      // After a stable window with no drift logged, promote to .parse() (strict).
      const parseResult = AdminVacancyDetailSchema.safeParse(normalized);
      if (!parseResult.success) {
        reportError(
          new Error('AdminVacancyDetail response shape drift'),
          {
            source: 'VacanciesController:getVacancyById',
            vacancyId: id,
            issues: parseResult.error.issues.map((i) => ({
              path: i.path.join('.'),
              code: i.code,
              message: i.message,
            })),
          },
        );
      }

      res.status(200).json({ success: true, data: normalized });
    } catch (error: unknown) {
      const msg = error instanceof Error ? error.message : String(error);
      reportError(
        error instanceof Error ? error : new Error(msg),
        { source: 'VacanciesController:getVacancyById' },
      );
      res.status(500).json({ success: false, error: 'Failed to fetch vacancy', details: msg });
    }
  }

  async getNextVacancyNumber(req: Request, res: Response): Promise<void> {
    try {
      const result = await this.db.query(
        `SELECT nextval('job_postings_vacancy_number_seq') AS next_vacancy_number`,
      );
      const nextVacancyNumber = parseInt(result.rows[0].next_vacancy_number);
      res.status(200).json({ success: true, data: { nextVacancyNumber } });
    } catch (error: unknown) {
      const msg = error instanceof Error ? error.message : String(error);
      reportError(
        error instanceof Error ? error : new Error(msg),
        { source: 'VacanciesController:getNextVacancyNumber' },
      );
      res.status(500).json({ success: false, error: 'Failed to get next vacancy number' });
    }
  }

  async getCasesForSelect(req: Request, res: Response): Promise<void> {
    const countries = await resolveCountriesOrRespond(this.db, res, undefined, 'VacanciesController:getCasesForSelect');
    if (!countries) return;
    try {
      const result = await this.db.query(`
        SELECT
          p.case_number   AS "caseNumber",
          p.id            AS "patientId",
          COALESCE(p.dependency_level, '') AS "dependencyLevel"
        FROM patients p
        WHERE p.case_number IS NOT NULL
          AND p.deleted_at IS NULL
          AND p.country = ANY($1::bpchar[])
          AND p.status IN ('ACTIVE', 'PENDING_ADMISSION', 'ADMISSION')
          AND EXISTS (
            SELECT 1 FROM patient_addresses pa
              WHERE pa.patient_id = p.id
                AND pa.archived_at IS NULL
          )
        ORDER BY p.case_number DESC
      `, [countries]);
      // Nível de dependência é dado de SAÚDE (`lex` fase 2, P3): sai só com `patient_clinical:read`.
      const cellsDoSelect = cellsOfRequest(req);
      const data = result.rows.map((r: { caseNumber: number; patientId: string; dependencyLevel: string }) => {
        const projetado = projectPatientInVacancy({ dependency_level: r.dependencyLevel }, cellsDoSelect);
        return { ...r, dependencyLevel: projetado.dependency_level ?? '' };
      });
      res.status(200).json({ success: true, data });
    } catch (error: unknown) {
      const msg = error instanceof Error ? error.message : String(error);
      reportError(
        error instanceof Error ? error : new Error(msg),
        { source: 'VacanciesController:getCasesForSelect' },
      );
      res.status(500).json({ success: false, error: 'Failed to fetch cases for select' });
    }
  }
}
