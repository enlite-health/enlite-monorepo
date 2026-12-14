/**
 * Peças comuns dos testes de CARACTERIZAÇÃO do lote R3 (INCERTO, card #72, T283): massa sintética `crr3-*` de paciente/vaga/prestador.
 *
 * Mesmo objetivo de `caracterizacaoL1.ts`/`caracterizacaoL5.ts` (de onde vêm o cliente HTTP, o pool e o prestador): gravar o que a rota
 * FAZ HOJE. Aqui só mora o que 2+ arquivos `caracterizacao-r3-*` usam. Sem PII, sem texto clínico: nomes `Paciente`/`Sintetico`.
 */
import type { Pool } from 'pg';
import { cleanWorkerProfile, completeWorkerProfile } from './aptoWorkerFixture';
import { limparWorkersSinteticos, semearWorkerSintetico } from './caracterizacaoL5';
import { setWorkerStatusForTest } from './setWorkerStatusForTest';

export const PREFIXO_R3 = 'crr3-';

/** Paciente sintético mínimo (a chave de limpeza é o `clickup_task_id` com o prefixo). */
export async function semearPacienteR3(pool: Pool, sufixo: string, campos: { zona?: string | null } = {}): Promise<string> {
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO patients (clickup_task_id, first_name, last_name, country, zone_neighborhood) VALUES ($1, 'Paciente', 'Sintetico', 'AR', $2) RETURNING id`,
    [`${PREFIXO_R3}pac-${sufixo}`, campos.zona ?? null],
  );
  return rows[0].id;
}

/** Vaga sintética (título `crr3-…`); `case_number` na faixa 93xxxx, que nenhum outro e2e usa. */
export async function semearVagaR3(
  pool: Pool,
  titulo: string,
  campos: { status?: string | null; caso?: number | null; paciente?: string | null; pais?: string; apagada?: boolean; coordenador?: string | null } = {},
): Promise<string> {
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO job_postings (title, status, case_number, patient_id, country, coordinator_name, deleted_at)
     VALUES ($1, $2, $3, $4, $5, $6, CASE WHEN $7::boolean THEN NOW() END) RETURNING id`,
    [`${PREFIXO_R3}${titulo}`, campos.status === undefined ? 'SEARCHING' : campos.status, campos.caso ?? null, campos.paciente ?? null, campos.pais ?? 'AR', campos.coordenador ?? null, campos.apagada ?? false],
  );
  return rows[0].id;
}

/** Prestador sintético; `registrado` o completa e o põe em REGISTERED (a candidatura só aceita REGISTERED — trigger do banco; o nome vira "Ficticia Teste"). */
export async function semearPrestadorR3(pool: Pool, campos: { registrado?: boolean } = {}): Promise<string> {
  const { id } = await semearWorkerSintetico(pool, PREFIXO_R3);
  if (campos.registrado) {
    await completeWorkerProfile(pool, id);
    await setWorkerStatusForTest(pool, id, 'REGISTERED');
  }
  return id;
}

/** Candidatura (`worker_job_applications`) e/ou encuadre do prestador na vaga (a candidatura já abre o encuadre por trigger: o encuadre pedido o atualiza). */
export async function ligarPrestadorAVagaR3(
  pool: Pool,
  workerId: string,
  vagaId: string,
  como: { candidatura?: boolean; encuadre?: { resultado: string | null; attended: boolean | null; data?: string } },
): Promise<void> {
  if (como.candidatura) {
    await pool.query(`INSERT INTO worker_job_applications (worker_id, job_posting_id, application_funnel_stage) VALUES ($1, $2, 'INVITED')`, [workerId, vagaId]);
  }
  if (como.encuadre) {
    await pool.query(`INSERT INTO encuadres (job_posting_id, worker_id, resultado, attended, interview_date) VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (worker_id, job_posting_id) DO UPDATE SET resultado = EXCLUDED.resultado, attended = EXCLUDED.attended, interview_date = EXCLUDED.interview_date`, [vagaId, workerId, como.encuadre.resultado, como.encuadre.attended, como.encuadre.data ?? null]);
  }
}

/** Apaga a massa `crr3-*` (filhos antes dos pais). `workerIds` são os prestadores semeados por `semearWorkerSintetico`. */
export async function limparMassaR3(pool: Pool, workerIds: readonly string[]): Promise<void> {
  const vagas = `(SELECT id FROM job_postings WHERE title LIKE '${PREFIXO_R3}%')`;
  await pool.query(`DELETE FROM encuadres WHERE job_posting_id IN ${vagas}`);
  await pool.query(`DELETE FROM worker_job_applications WHERE job_posting_id IN ${vagas}`);
  await pool.query(`DELETE FROM job_postings WHERE title LIKE '${PREFIXO_R3}%'`);
  await pool.query(`DELETE FROM patients WHERE clickup_task_id LIKE '${PREFIXO_R3}%'`);
  await cleanWorkerProfile(pool, [...workerIds]);
  await limparWorkersSinteticos(pool, workerIds);
}
