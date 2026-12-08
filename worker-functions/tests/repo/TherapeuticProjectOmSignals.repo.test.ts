/**
 * TherapeuticProjectRepository.createVersion × lista de sinais da OM (F4A, T134) contra POSTGRES REAL; o KMS é um espião.
 *
 *   DATABASE_URL=... npx jest --config jest.config.repo.js TherapeuticProjectOmSignals --maxWorkers=2
 *
 * O que se prova (DC-19/DC-20):
 *   · ORDEM: cada `encrypt` roda ANTES da transação da versão (a sonda tenta `SELECT … FOR UPDATE NOWAIT` no paciente no instante do `encrypt`: se a
 *     transação já segurasse a trava, a sonda falharia com 55P03) e o INSERT da lista vem DEPOIS (a linha existe quando `createVersion` volta);
 *   · controle positivo da sonda: uma transação que SEGURA a trava é vista pela mesma sonda;
 *   · KMS lançando → `OmSignalsEncryptionError`, 0 versão e 0 linha de lista;
 *   · `edit` sem `omSignals` não chama o `encrypt` e copia o ciphertext.
 * Dado 100% sintético: rótulos "Señal sintética QA n"; ciphertext do espião `CIFRADO-ESPIA:<n>`.
 */
import { Pool } from 'pg';
import { OmSignalsEncryptionError } from '../../src/modules/case/infrastructure/therapeuticProjectErrors';
import { TherapeuticProjectOmSignalsStore, type OmSignalsCipher } from '../../src/modules/case/infrastructure/TherapeuticProjectOmSignalsStore';

const DATABASE_URL = process.env.DATABASE_URL || 'postgresql://enlite_admin:enlite_password@127.0.0.1:5461/enlite_e2e';
const PATIENT = 'ee4a0000-0a00-0002-0001-000000000001';

/** Terminologia mínima: toda URI resolve para a categoria REAL 6A23 e para o capítulo 06 (o catálogo vem das migrations 587/589). */
const terminologia = {
  getByUri: async (uri: string) => ({ uri, code: { value: '6A23' }, titleEs: 't', titleEn: null, chapter: '06', release: 'r', kind: 'stem', isLeaf: true, parentUri: null }),
  ancestorsOf: async () => ({ chapter: { code: '06', title: 'Capítulo sintético' } }),
  search: async () => [],
  listChapters: async () => [],
} as never;

describe('TherapeuticProjectRepository × lista de sinais da OM (Postgres real, KMS espião) @integration', () => {
  let pool: Pool;
  let sonda: Pool;
  let serviceId: string;
  let omObj: string;
  let omAct: string;
  const eventos: string[] = [];
  let travaSegurada: boolean[] = [];

  /** Verdadeiro se OUTRA conexão não consegue travar o paciente (= há transação segurando o `FOR UPDATE`). */
  async function pacienteTravado(): Promise<boolean> {
    const c = await sonda.connect();
    try {
      await c.query('BEGIN');
      await c.query('SELECT id FROM patients WHERE id = $1 FOR UPDATE NOWAIT', [PATIENT]);
      return false;
    } catch (err) {
      if ((err as { code?: string }).code === '55P03') return true;
      throw err;
    } finally {
      await c.query('ROLLBACK');
      c.release();
    }
  }

  class KmsEspiao implements OmSignalsCipher {
    falhar = false;
    chamadas = 0;
    async encrypt(texto: string): Promise<string | null> {
      this.chamadas += 1;
      eventos.push('encrypt');
      travaSegurada.push(await pacienteTravado());
      if (this.falhar) throw new Error('KMS fora');
      return `CIFRADO-ESPIA:${texto.length}:${this.chamadas}`;
    }
    async decrypt(c: string): Promise<string> { return c; }
  }
  const kms = new KmsEspiao();
  let repo: import('../../src/modules/case/infrastructure/TherapeuticProjectRepository').TherapeuticProjectRepository;

  const body = (over: Record<string, unknown> = {}) => ({
    contractedServiceId: serviceId, modality: 'IN_PERSON' as const,
    diagnoses: [{ uri: 'test://f4a-repo/dx', title: 'Dx sintético' }],
    clinicalContext: 'Síntesis sintética.', generalObjective: 'Objetivo sintético.',
    startDate: '2026-09-01', endDate: '2026-12-31', contactRefs: [], careTeamIds: [], contactStatus: {},
    diagnosisPlans: [{ diagnosisUri: 'test://f4a-repo/dx', specificObjectiveIds: [omObj], activityIds: [omAct] }],
    ...over,
  });
  const listaDe = async (versionId: string) => (await pool.query(`SELECT position, label_encrypted FROM therapeutic_project_om_options WHERE pti_version_id = $1 ORDER BY position`, [versionId])).rows;
  const versoes = async (): Promise<number> => Number((await pool.query(`SELECT count(*) AS n FROM patient_therapeutic_projects WHERE patient_id = $1`, [PATIENT])).rows[0].n);

  beforeAll(async () => {
    process.env.DATABASE_URL = DATABASE_URL;
    pool = new Pool({ connectionString: DATABASE_URL, max: 3 });
    sonda = new Pool({ connectionString: DATABASE_URL, max: 2 });
    await pool.query(`DELETE FROM patients WHERE id = $1`, [PATIENT]);
    await pool.query(`INSERT INTO patients (id, clickup_task_id, first_name, last_name, country, is_test) VALUES ($1, 'e2e-f4a-repo', 'Paciente', 'Sintético', 'AR', true)`, [PATIENT]);
    serviceId = (await pool.query(`INSERT INTO patient_contracted_services (patient_id, service_code, created_by, updated_by) VALUES ($1, 'AT', 'e2e', 'e2e') RETURNING id`, [PATIENT])).rows[0].id;
    omObj = (await pool.query(`SELECT o.id FROM therapeutic_objective_icd_categories l JOIN therapeutic_specific_objectives o ON o.id = l.objective_id WHERE l.category_code = '6A23' AND o.service_code = 'AT' AND o.active AND o.daily_scale_code = 'OM' LIMIT 1`)).rows[0].id;
    omAct = (await pool.query(`SELECT a.id FROM therapeutic_activity_icd_categories l JOIN therapeutic_activities a ON a.id = l.activity_id WHERE l.category_code = '6A23' AND a.objective_id = $1 AND a.active AND a.daily_scale_code = 'OM' LIMIT 1`, [omObj])).rows[0].id;
    const { TherapeuticProjectRepository } = await import('../../src/modules/case/infrastructure/TherapeuticProjectRepository');
    repo = new TherapeuticProjectRepository(terminologia, undefined, undefined, new TherapeuticProjectOmSignalsStore(kms));
  });
  afterAll(async () => {
    await pool.query(`DELETE FROM patients WHERE id = $1`, [PATIENT]);
    const { DatabaseConnection } = await import('../../src/shared/database/DatabaseConnection');
    await DatabaseConnection.getInstance().close();
    await sonda.end();
    await pool.end();
  });
  beforeEach(() => { kms.falhar = false; kms.chamadas = 0; travaSegurada = []; eventos.length = 0; });

  it('controle positivo da sonda: com uma transação SEGURANDO o FOR UPDATE do paciente, a sonda enxerga a trava; solta, não', async () => {
    const c = await pool.connect();
    try {
      await c.query('BEGIN');
      await c.query('SELECT id FROM patients WHERE id = $1 FOR UPDATE', [PATIENT]);
      expect(await pacienteTravado()).toBe(true);
      await c.query('ROLLBACK');
    } finally {
      c.release();
    }
    expect(await pacienteTravado()).toBe(false);
  });

  it('ORDEM: o encrypt de CADA rótulo acontece ANTES da transação (a sonda nunca vê a trava) e o insert da lista vem depois', async () => {
    const v = await repo.createVersion({
      mode: 'new', patientId: PATIENT, actorUid: 'e2e-f4a', version: body({ omSignals: [{ itemKind: 'objective', itemId: omObj, labels: ['Señal sintética QA 1', 'Señal sintética QA 2', 'Señal sintética QA 3'] }] }),
    });
    expect(kms.chamadas).toBe(3);
    expect(travaSegurada).toEqual([false, false, false]); // nenhum encrypt com a transação da versão aberta
    const lista = await listaDe(v.id);
    expect(lista.map((l) => l.position)).toEqual([1, 2, 3]); // o insert veio depois: as 3 linhas existem quando createVersion volta
    expect(lista.every((l) => /^CIFRADO-ESPIA:/.test(l.label_encrypted))).toBe(true);
  });

  it('KMS lançando → OmSignalsEncryptionError (503 na borda), 0 versão nova e 0 linha de lista', async () => {
    const antes = await versoes();
    const linhasAntes = Number((await pool.query(`SELECT count(*) AS n FROM therapeutic_project_om_options o JOIN patient_therapeutic_projects v ON v.id = o.pti_version_id WHERE v.patient_id = $1`, [PATIENT])).rows[0].n);
    kms.falhar = true;
    await expect(repo.createVersion({
      mode: 'new', patientId: PATIENT, actorUid: 'e2e-f4a', version: body({ omSignals: [{ itemKind: 'objective', itemId: omObj, labels: ['Señal sintética QA 1'] }] }),
    })).rejects.toBeInstanceOf(OmSignalsEncryptionError);
    expect(await versoes()).toBe(antes);
    const linhasDepois = Number((await pool.query(`SELECT count(*) AS n FROM therapeutic_project_om_options o JOIN patient_therapeutic_projects v ON v.id = o.pti_version_id WHERE v.patient_id = $1`, [PATIENT])).rows[0].n);
    expect(linhasDepois).toBe(linhasAntes);
  });

  it('edit SEM omSignals: 0 chamadas ao encrypt e a lista da origem é copiada (ciphertext igual, linhas novas)', async () => {
    const origem = (await pool.query(`SELECT id FROM patient_therapeutic_projects WHERE patient_id = $1 ORDER BY created_at DESC LIMIT 1`, [PATIENT])).rows[0].id;
    const antes = await listaDe(origem);
    expect(antes).toHaveLength(3); // controle: há o que copiar
    const v = await repo.createVersion({ mode: 'edit', patientId: PATIENT, actorUid: 'e2e-f4a', fromVersionId: origem, version: body({ modality: 'ONLINE' }) });
    expect(kms.chamadas).toBe(0);
    expect(await listaDe(v.id)).toEqual(antes);
  });
});
