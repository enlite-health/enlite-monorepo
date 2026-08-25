import { Pool, PoolClient } from 'pg';
import { DatabaseConnection } from '@shared/database/DatabaseConnection';
import { PatientClinical } from '../domain/PatientClinical';
import type { DependencyLevel } from '../domain/enums/DependencyLevel';
import type { ClinicalSpecialty } from '../domain/enums/ClinicalSpecialty';
import type { Profession } from '../../worker/domain/enums/Profession';

export interface PatientClinicalUpsertInput {
  patientId: string;
  diagnosis?: string | null;
  dependencyLevel?: DependencyLevel | null;
  clinicalSpecialty?: ClinicalSpecialty | null;
  /**
   * A leitura da origem foi POSSÍVEL? `false` ⇒ `clinical_specialty` não é tocada.
   *
   * Não confundir com `clinicalSpecialty === null`: `null` com `readable:true` é vazio
   * legítimo e É gravado (D-E). `readable:false` é "não consegui ler" e não escreve nada.
   * Ausente = `true`, para que nenhum chamador antigo pare de escrever em silêncio.
   */
  clinicalSpecialtyReadable?: boolean;
  /** @deprecated Use clinicalSpecialty instead. Preserved for backward compat. */
  clinicalSegments?: string | null;
  /** TEXT[] in DB after migration 139. */
  serviceType?: Profession[] | null;
  /**
   * ⚠️ REMOVIDO do tipo em 25/08/2026 — não é omissão.
   *
   * `patients.device_type` é DERIVADO de `patient_device_types` (migration 290). Enquanto o
   * campo existisse aqui, um chamador o preencheria de boa-fé e a escrita venceria o trigger,
   * porque acontece depois dele. Tirar do TIPO é o que impede isso em tempo de compilação, e
   * não só por convenção escrita num comentário.
   *
   * Para mudar o dispositivo de um paciente: escreva o CONJUNTO em `patient_device_types`
   * (`PatientDeviceTypeRepository.replaceForPatient`). O escalar se ajusta sozinho.
   */
  additionalComments?: string | null;
  hasJudicialProtection?: boolean | null;
  hasCud?: boolean | null;
  hasConsent?: boolean | null;
}

/**
 * PatientClinicalRepository — persists clinical fields of a patient.
 * Backed by Postgres TODAY. Future: Healthcare API (month 9).
 * Does NOT join workers, job_postings, or any domain outside patient.
 */
export class PatientClinicalRepository {
  private pool: Pool;

  constructor() {
    this.pool = DatabaseConnection.getInstance().getPool();
  }

  async upsert(
    input: PatientClinicalUpsertInput,
    client?: PoolClient,
  ): Promise<void> {
    const executor = client ?? this.pool;

    // serviceType is TEXT[] in DB after migration 139.
    // Pass null when empty array to avoid storing [].
    const serviceTypeValue =
      input.serviceType !== undefined && input.serviceType !== null && input.serviceType.length > 0
        ? input.serviceType
        : null;

    await executor.query(
      `UPDATE patients SET
        diagnosis               = $2,
        dependency_level        = $3,
        clinical_segments       = $4,
        service_type            = $5,
        -- ATENCAO: a coluna do dispositivo NAO esta aqui, e a ausencia e o desenho
        -- (migration 290 / F64). Ela e DERIVADA da tabela do conjunto, por trigger. Antes a
        -- atribuicao era incondicional, com ?? null -- e como o mapper do ClickUp nunca
        -- produz o campo, TODO webhook gravava NULL. Era inofensivo so porque a coluna estava
        -- em 0 de 408 em producao; com o backfill dos 253, o primeiro webhook de cada
        -- paciente apagaria tudo, com success:true no retorno (F43).
        -- Reintroduzir a linha desfaz o trigger em silencio: o repositorio escreve DEPOIS
        -- dele e ganha por ser o ultimo. Para mudar o escalar, mude o CONJUNTO.
        -- (sem crases: este SQL vive num template literal, e crase o encerra.)
        additional_comments     = $6,
        has_judicial_protection = $7,
        has_cud                 = $8,
        has_consent             = $9,
        clinical_specialty      = CASE WHEN $11::boolean THEN $10 ELSE clinical_specialty END,
        updated_at              = NOW()
       WHERE id = $1`,
      [
        input.patientId,
        input.diagnosis              ?? null,
        input.dependencyLevel        ?? null,
        input.clinicalSegments       ?? null,
        serviceTypeValue,
        input.additionalComments     ?? null,
        input.hasJudicialProtection  ?? null,
        input.hasCud                 ?? null,
        input.hasConsent             ?? null,
        input.clinicalSpecialty      ?? null,
        // ⚠️ O 12º parâmetro é o conserto do ALTA da rodada 4 do QA-caça da 2.2, e ele é a
        // MESMA distinção da D167 — um nível acima, no DERIVADO.
        //
        // Antes: `clinical_specialty = $11` com `?? null`. Um `null` chegando aqui significava
        // DUAS coisas — "a origem não preencheu" (vazio legítimo, e a D-E manda gravar: dado
        // congelado *parece* dado) e "a origem mandou um valor que o catálogo não traduziu"
        // (leitura impossível, e gravar apaga). O 2º caso apagava `'ASD'` de um paciente e não
        // punha nada no lugar: o cru estava protegido por `skipped-unreadable` e o derivado era
        // apagado no MESMO webhook. Medido pelo QA-caça com uuid desconhecido.
        //
        // Agora o chamador declara qual dos dois é. `false` NÃO grava — e não grava é diferente
        // de gravar o que já estava: a coluna fica com o valor anterior porque a expressão
        // devolve `clinical_specialty`, sem COALESCE e sem leitura prévia.
        //
        // Default `true` de propósito: todo chamador anterior a esta mudança escrevia sempre, e
        // um default `false` os faria parar de escrever em silêncio — trocaria um apagamento por
        // um congelamento, que é pior porque não aparece.
        input.clinicalSpecialtyReadable ?? true,
      ],
    );
  }

  async findByPatientId(patientId: string): Promise<PatientClinical | null> {
    const result = await this.pool.query<PatientClinical>(
      `SELECT
        id AS "patientId",
        diagnosis, dependency_level AS "dependencyLevel",
        clinical_segments AS "clinicalSegments",
        service_type AS "serviceType", device_type AS "deviceType",
        additional_comments AS "additionalComments",
        has_judicial_protection AS "hasJudicialProtection",
        has_cud AS "hasCud", has_consent AS "hasConsent"
       FROM patients WHERE id = $1`,
      [patientId],
    );
    return result.rows[0] ?? null;
  }
}
