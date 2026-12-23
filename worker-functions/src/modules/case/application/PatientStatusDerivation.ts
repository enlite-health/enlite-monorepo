/**
 * PatientStatusDerivation — a alocação no itinerário deriva o estado do paciente (cadeia Fase 15,
 * quadro A; DX-15.9, DX-15.12).
 *
 * A função pura decide (`derivarEstadoPaciente`); esta classe só lê, conta e move — sempre no
 * `client` da transação do escritor (alocar, encerrar, montar), como a ÚLTIMA escrita dela:
 *   - o sujeito (status travado, país, montado) sai de `PatientStatusDerivationReader`;
 *   - os serviços saem da MESMA leitura do Kanban (`readForPatientWith` — a vaga viva do quadro;
 *     serviço sem vacante viva não conta);
 *   - `cobertas`/`scheduleHours` são a conta da Fase 7 (`buildServiceCoverages`) na data de operação
 *     do país; a ausência datada não entra na conta;
 *   - move pelo escritor de estado (`MovePatientStatus`, injetado; o padrão é a instância Pg da infraestrutura — `application/` nunca importa `interfaces/`) com `changeSource: 'system'` e o client recebido (nenhum
 *     BEGIN/COMMIT próprio — comitaria a alocação no meio).
 * A recusa da completude (`PatientStatusNotReadyError`) não desfaz a alocação: o estado fica e a
 * recusa vai para `logger.warn` sem PII . Qualquer outro erro propaga.
 * A derivação é incondicional: sem feature flag (D476).
 * Montagem automática (D1046): sem montagem e 100% coberto (`deveMontarSozinho`) → grava a montagem no MESMO log append-only do
 * botão (`patient_itinerary_assembly`), autor `ASSEMBLED_BY_SYSTEM`, no MESMO client, ANTES de mover — e a regra roda já montada.
 * Parcial/zero sem montagem: nada (a trava da D429 fica). Efeito declarado: com a ponte do Ana Care ligada (P4), montar dispara a escrita lá.
 */
import * as functions from 'firebase-functions';
import type { PoolClient } from 'pg';
import { derivarEstadoPaciente, deveMontarSozinho, type EntradaDerivacao, type ServicoParaDerivar } from '../domain/derivarEstadoPaciente';
import { PatientStatusDerivationReader, type DerivationSubject } from '../infrastructure/PatientStatusDerivationReader';
import { PatientKanbanServicesReader, type KanbanServicesRows } from '../infrastructure/PatientKanbanServicesReader';
import { buildServiceCoverages, operationDateOf } from './itineraryCoverage';
import { PatientStatusNotReadyError, type MovePatientStatus } from './PatientStatusWriter';
import { movePatientStatus as compositionMovePatientStatus } from '../infrastructure/patientStatusWriterInstance';
import { ItineraryAssemblyWriter } from '../infrastructure/ItineraryAssemblyWriter';

/** Autor da montagem automática (D1046) em `patient_itinerary_assembly.assembled_by` — o mesmo rótulo do `changeSource` da derivação. */
export const ASSEMBLED_BY_SYSTEM = 'system';

export type DerivationOutcome = 'not_subject' | 'unchanged' | 'moved' | 'not_ready';

export interface PatientStatusDerivationPort {
  run(client: PoolClient, patientId: string, now: Date): Promise<DerivationOutcome>;
}

export interface DerivationSubjectReaderPort {
  readSubjectWith(client: PoolClient, patientId: string, lock?: boolean): Promise<DerivationSubject | null>;
}

/** A entrada da regra pura + o sujeito (spec 069: a pré-visão do estado novo chama a MESMA regra com a cobertura simulada). */
export interface DerivationEvaluation {
  subject: DerivationSubject;
  input: EntradaDerivacao;
}

/**
 * Cobertura SIMULADA (spec 069, pré-visão do "No vuelve más"): a MESMA conta, sobre as faixas/alocações lidas depois de `transform`,
 * na data `asOf` (D, o 1º dia sem a pessoa). Nunca escreve.
 */
export interface DerivationSimulation {
  asOf: string;
  transform(rows: KanbanServicesRows): KanbanServicesRows;
}

export interface DerivationServicesReaderPort {
  readForPatientWith(client: PoolClient, patientId: string): Promise<KanbanServicesRows | null>;
}

export interface DerivationAssemblyWriterPort {
  insertAssembly(client: PoolClient, patientId: string, actorUid: string): Promise<unknown>;
}

export interface PatientStatusDerivationDeps {
  subjectReader?: DerivationSubjectReaderPort;
  servicesReader?: DerivationServicesReaderPort;
  moveStatus?: MovePatientStatus;
  assemblyWriter?: DerivationAssemblyWriterPort;
}

export class PatientStatusDerivation implements PatientStatusDerivationPort {
  private readonly subjectReader: DerivationSubjectReaderPort;
  private readonly servicesReader: DerivationServicesReaderPort;
  private readonly moveStatus: MovePatientStatus;
  private readonly assemblyWriter: DerivationAssemblyWriterPort;

  constructor(deps: PatientStatusDerivationDeps = {}) {
    this.subjectReader = deps.subjectReader ?? new PatientStatusDerivationReader();
    this.servicesReader = deps.servicesReader ?? new PatientKanbanServicesReader();
    this.moveStatus = deps.moveStatus ?? compositionMovePatientStatus;
    this.assemblyWriter = deps.assemblyWriter ?? new ItineraryAssemblyWriter();
  }

  /**
   * Lê o sujeito e a cobertura e monta a entrada da regra pura (`derivarEstadoPaciente`). `lock: false` = só leitura (pré-visão
   * do pedido de substituição, spec 069): nenhum `FOR UPDATE`. `null` = não é sujeito (sem paciente).
   */
  async evaluate(
    client: PoolClient,
    patientId: string,
    now: Date,
    opts: { lock: boolean; simulate?: DerivationSimulation } = { lock: true },
  ): Promise<DerivationEvaluation | null> {
    const subject = await this.subjectReader.readSubjectWith(client, patientId, opts.lock);
    if (!subject) return null;

    const read = (await this.servicesReader.readForPatientWith(client, patientId)) ?? { patientId, country: subject.country, services: [], slots: [] };
    const rows = opts.simulate ? opts.simulate.transform(read) : read;
    const asOf = opts.simulate?.asOf ?? operationDateOf(subject.country, now);
    // 1 item por serviço, na MESMA ordem de `rows.services` (molde `ListKanbanServicesUseCase`).
    const servicos: ServicoParaDerivar[] = buildServiceCoverages(rows, asOf).map((coverage, index) => ({
      temVacanteViva: rows.services[index].liveVacancyId !== null,
      cobertas: coverage.cobertas,
      total: coverage.scheduleHours,
    }));
    return { subject, input: { status: subject.status, montado: subject.montado, servicos } };
  }

  async run(client: PoolClient, patientId: string, now: Date): Promise<DerivationOutcome> {
    const evaluation = await this.evaluate(client, patientId, now);
    if (!evaluation) return 'not_subject';
    const { subject } = evaluation;
    let { input } = evaluation;

    if (deveMontarSozinho(input)) {
      await this.assemblyWriter.insertAssembly(client, patientId, ASSEMBLED_BY_SYSTEM);
      input = { ...input, montado: true };
    }

    const alvo = derivarEstadoPaciente(input);
    if (alvo === null || alvo === subject.status) return 'unchanged';

    try {
      await this.moveStatus(patientId, alvo, { changeSource: 'system' }, client);
      return 'moved';
    } catch (err) {
      if (err instanceof PatientStatusNotReadyError) {
        functions.logger.warn('patient_status.derivation_not_ready', {
          patientId,
          from: subject.status,
          to: alvo,
          code: err.code,
          missing: err.missing,
        });
        return 'not_ready';
      }
      throw err;
    }
  }
}
