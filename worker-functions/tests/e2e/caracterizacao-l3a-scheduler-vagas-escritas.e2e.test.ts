/**
 * Caracterização L3a (scheduler-service) — grupo VAGAS, ESCRITAS DO PAINEL (4 rotas; T280 nº 66, 325, 348, 350; card #72, T283).
 *
 *   66  PUT  /api/admin/encuadres/:id/result                              325 POST /api/admin/vacancies/:id/resolve-address-review
 *   348 POST /api/admin/vacancies/blocked-applications/:blockedId/promote  350 POST /api/admin/vacancies/blocked-applications/:blockedId/restore
 *
 * HTTP real contra a API da stack de teste, Postgres real, nenhum mock de dado.
 *
 * Efeito para fora: 325 geocodifica o endereço novo (`GeocodingService`, Google Geocoding — "sem porta?" = SIM: o construtor aceita um
 * `geocoder?` mas o `index.ts` instancia sem argumento; T287). Gravado COM A CHAMADA BLOQUEADA: o contêiner da API não tem
 * `GOOGLE_MAPS_API_KEY` (sem chave o geocoder devolve null SEM chamar a rede) e `maps.googleapis.com` resolve para 127.0.0.1 em
 * `docker-compose.test.yml`. Consequência gravada: o endereço novo SEMPRE nasce com `lat`/`lng` NULL aqui; o ramo "geocodificou" não é
 * alcançável sem porta e fica sem teste. 66, 348 e 350 não têm efeito para fora.
 *
 * LISTA (comportamento gravado como está, sem conserto):
 *   - 66: `PUT /encuadres/:id/result` com `resultado` que NÃO é de rejeição zera `rejection_reason_category` (sobrescreve com NULL) mas MANTÉM o
 *     `rejection_reason` antigo (COALESCE): um encuadre SELECCIONADO pode ficar com motivo de rejeição. `rejectionReason` de texto livre estoura o
 *     CHECK `encuadres_rejection_reason_check` (só other/incompatible_schedule/distance) → 500, porque a rota só valida a categoria. Recalcula `workers.avg_quality_rating`
 *     do selecionado a cada chamada (vira NULL se o worker não tem auditoria com nota). Id que não é UUID → 500 com a mensagem do Postgres.
 *   - 325: a checagem "o endereço é do paciente da vaga" SÓ roda quando a vaga TEM paciente. Vaga sem paciente aceita o endereço de QUALQUER paciente
 *     (200); e com UUID de endereço inexistente estoura a FK → 500 com `details` = mensagem do driver.
 *   - 66, 325, 348, 350 não têm `untilEnforced`: com o engine ABAC desligado qualquer staff (até `recruiter`) executa; só falta de token dá 401.
 *   - 350 `restore` não confere se o card estava rechazado: restaurar um bloqueio que nunca foi dispensado responde 200 igual (no-op de dado,
 *     mas `updated_at` anda).
 */
import { Pool } from 'pg';
import { randomUUID } from 'crypto';
import { staffAuth } from './helpers/staffAuth';
import { clienteApi, novoPool, UUID_INEXISTENTE } from './helpers/caracterizacaoL1';

const TAG = `crl3a-es-${Date.now()}`;

describe('L3a · vagas — escritas do painel, 4 rotas (caracterização pela borda)', () => {
  const api = clienteApi();
  let pool: Pool;
  let admin: Awaited<ReturnType<typeof staffAuth>>;
  let recruiter: Awaited<ReturnType<typeof staffAuth>>;
  const pacientes: string[] = [];
  const vagas: string[] = [];
  const workers: string[] = [];
  let seq = 0;

  async function semearPaciente(): Promise<{ id: string; enderecoId: string }> {
    const id = randomUUID();
    await pool.query(
      `INSERT INTO patients (id, clickup_task_id, first_name, last_name, country, status, is_test) VALUES ($1, $2, 'Crl3aPaciente', 'Sintetico', 'AR', 'ACTIVE', true)`,
      [id, `${TAG}-${++seq}-${id.slice(0, 6)}`],
    );
    pacientes.push(id);
    const enderecoId = (
      await pool.query<{ id: string }>(`INSERT INTO patient_addresses (patient_id, address_formatted, is_default, source) VALUES ($1, 'Calle Sintetica 10, CABA', true, 'admin_manual') RETURNING id`, [id])
    ).rows[0].id;
    return { id, enderecoId };
  }

  async function semearVaga(opts: { patientId?: string | null; draft?: boolean; status?: string } = {}): Promise<string> {
    const vn = (await pool.query<{ vn: string }>("SELECT nextval('job_postings_vacancy_number_seq') AS vn")).rows[0].vn;
    const caso = 94000 + parseInt(vn, 10);
    const id = (
      await pool.query<{ id: string }>(
        `INSERT INTO job_postings (vacancy_number, case_number, title, status, country, patient_id, is_draft) VALUES ($1, $2, $3, $4, 'AR', $5, $6) RETURNING id`,
        [vn, caso, `${TAG} CASO ${caso}`, opts.status ?? 'SEARCHING', opts.patientId ?? null, opts.draft ?? false],
      )
    ).rows[0].id;
    vagas.push(id);
    return id;
  }

  async function semearWorker(status: string): Promise<string> {
    const id = (
      await pool.query<{ id: string }>(
        `INSERT INTO workers (auth_uid, email, status, country, timezone) VALUES ($1, $2, $3, 'AR', 'America/Argentina/Buenos_Aires') RETURNING id`,
        [`${TAG}-w-${++seq}`, `${TAG}-w${seq}@e2e.local`, status],
      )
    ).rows[0].id;
    workers.push(id);
    return id;
  }

  async function semearEncuadre(vagaId: string, workerId: string | null): Promise<string> {
    const id = randomUUID();
    await pool.query(`INSERT INTO encuadres (id, job_posting_id, worker_id, resultado, attended) VALUES ($1, $2, $3, 'PENDIENTE', true)`, [id, vagaId, workerId]);
    return id;
  }

  async function semearBloqueio(workerId: string, vagaId: string, dispensado = false): Promise<string> {
    return (
      await pool.query<{ id: string }>(
        `INSERT INTO worker_blocked_applications (worker_id, job_posting_id, blocked_reason, blocked_reason_at_attempt, dismissed_at, dismissed_reason)
         VALUES ($1, $2, 'registration_incomplete', 'registration_incomplete', $3, $4) RETURNING id`,
        [workerId, vagaId, dispensado ? new Date() : null, dispensado ? 'motivo sintetico' : null],
      )
    ).rows[0].id;
  }

  beforeAll(async () => {
    pool = novoPool();
    admin = await staffAuth('crl3a-es-admin', 'admin');
    recruiter = await staffAuth('crl3a-es-recruiter', 'recruiter');
  });

  afterAll(async () => {
    await pool.query(`DELETE FROM worker_job_applications WHERE job_posting_id = ANY($1)`, [vagas]);
    await pool.query(`DELETE FROM worker_blocked_applications WHERE job_posting_id = ANY($1)`, [vagas]);
    await pool.query(`DELETE FROM encuadres WHERE job_posting_id = ANY($1)`, [vagas]);
    await pool.query(`DELETE FROM job_posting_audit_log WHERE job_posting_id = ANY($1)`, [vagas]);
    await pool.query(`DELETE FROM job_postings WHERE id = ANY($1)`, [vagas]);
    await pool.query(`DELETE FROM patient_addresses WHERE patient_id = ANY($1)`, [pacientes]);
    await pool.query(`DELETE FROM patients WHERE id = ANY($1)`, [pacientes]);
    await pool.query(`DELETE FROM workers WHERE id = ANY($1)`, [workers]);
    await pool.end();
  });

  describe('T280 #66 — PUT /api/admin/encuadres/:id/result', () => {
    const url = (id: string) => `/api/admin/encuadres/${id}/result`;
    const lerEncuadre = async (id: string) =>
      (await pool.query(`SELECT resultado, rejection_reason_category, rejection_reason, role FROM encuadres WHERE id = $1`, [id])).rows[0];

    it('401 sem token; o banco não muda', async () => {
      const enc = await semearEncuadre(await semearVaga(), null);
      expect((await api.put(url(enc), { resultado: 'SELECCIONADO' })).status).toBe(401);
      expect((await lerEncuadre(enc)).resultado).toBe('PENDIENTE');
    });

    it('400 `resultado is required`, 400 `Invalid resultado: X`, 400 `Invalid rejectionReasonCategory: X`; o banco não muda', async () => {
      const enc = await semearEncuadre(await semearVaga(), null);
      const sem = await api.put(url(enc), {}, { headers: admin.headers });
      expect(sem.status).toBe(400);
      expect(sem.data).toEqual({ success: false, error: 'resultado is required' });

      const invalido = await api.put(url(enc), { resultado: 'QUALQUER' }, { headers: admin.headers });
      expect(invalido.status).toBe(400);
      expect(invalido.data).toEqual({ success: false, error: 'Invalid resultado: QUALQUER' });

      const categoria = await api.put(url(enc), { resultado: 'RECHAZADO', rejectionReasonCategory: 'NAO_EXISTE' }, { headers: admin.headers });
      expect(categoria.status).toBe(400);
      expect(categoria.data).toEqual({ success: false, error: 'Invalid rejectionReasonCategory: NAO_EXISTE' });
      expect((await lerEncuadre(enc)).resultado).toBe('PENDIENTE');
    });

    it('404 `Encuadre <id> not found` para encuadre inexistente', async () => {
      const res = await api.put(url(UUID_INEXISTENTE), { resultado: 'SELECCIONADO' }, { headers: admin.headers });
      expect(res.status).toBe(404);
      expect(res.data).toEqual({ success: false, error: `Encuadre ${UUID_INEXISTENTE} not found` });
    });

    it('LISTA: id que não é UUID → 500 com a mensagem do Postgres no corpo (não 400/404)', async () => {
      const res = await api.put(url('nao-e-uuid'), { resultado: 'SELECCIONADO' }, { headers: admin.headers });
      expect(res.status).toBe(500);
      expect(res.data.success).toBe(false);
      expect(String(res.data.error)).toContain('uuid');
    });

    it('200 { success, data: { success, encuadreId, resultado } } e grava resultado + categoria + motivo; aceita os 7 resultados', async () => {
      const enc = await semearEncuadre(await semearVaga(), null);
      const res = await api.put(url(enc), { resultado: 'RECHAZADO', rejectionReasonCategory: 'DISTANCE', rejectionReason: 'distance' }, { headers: admin.headers });
      expect(res.status).toBe(200);
      expect(res.data).toEqual({ success: true, data: { success: true, encuadreId: enc, resultado: 'RECHAZADO' } });
      expect(await lerEncuadre(enc)).toMatchObject({ resultado: 'RECHAZADO', rejection_reason_category: 'DISTANCE', rejection_reason: 'distance' });

      for (const r of ['SELECCIONADO', 'AT_NO_ACEPTA', 'REPROGRAMAR', 'REEMPLAZO', 'BLACKLIST', 'PENDIENTE', 'RECHAZADO']) {
        const ok = await api.put(url(enc), { resultado: r }, { headers: admin.headers });
        expect(ok.status).toBe(200);
        expect((await lerEncuadre(enc)).resultado).toBe(r);
      }
    });

    it('LISTA: `rejectionReason` de texto livre → 500 (o CHECK do banco só aceita other/incompatible_schedule/distance e a rota só valida a CATEGORIA); o banco não muda', async () => {
      const enc = await semearEncuadre(await semearVaga(), null);
      const res = await api.put(url(enc), { resultado: 'RECHAZADO', rejectionReason: 'texto livre sintetico' }, { headers: admin.headers });
      expect(res.status).toBe(500);
      expect(res.data.success).toBe(false);
      expect(String(res.data.error)).toContain('encuadres_rejection_reason_check');
      expect((await lerEncuadre(enc)).resultado).toBe('PENDIENTE');
    });

    it('LISTA: mudar para SELECCIONADO sem categoria zera a categoria mas MANTÉM o motivo de rejeição antigo (COALESCE)', async () => {
      const enc = await semearEncuadre(await semearVaga(), null);
      await api.put(url(enc), { resultado: 'RECHAZADO', rejectionReasonCategory: 'DISTANCE', rejectionReason: 'other' }, { headers: admin.headers });
      const res = await api.put(url(enc), { resultado: 'SELECCIONADO' }, { headers: admin.headers });
      expect(res.status).toBe(200);
      expect(await lerEncuadre(enc)).toMatchObject({ resultado: 'SELECCIONADO', rejection_reason_category: null, rejection_reason: 'other' });
    });

    it('LISTA: recalcula workers.avg_quality_rating do selecionado (sem auditoria com nota vira NULL); worker de OUTRO encuadre não muda', async () => {
      const w = await semearWorker('REGISTERED');
      const outro = await semearWorker('REGISTERED');
      await pool.query(`UPDATE workers SET avg_quality_rating = 4.5 WHERE id = ANY($1)`, [[w, outro]]);
      const enc = await semearEncuadre(await semearVaga(), w);
      const res = await api.put(url(enc), { resultado: 'SELECCIONADO' }, { headers: admin.headers });
      expect(res.status).toBe(200);
      const nota = async (id: string) => (await pool.query(`SELECT avg_quality_rating AS n FROM workers WHERE id = $1`, [id])).rows[0].n;
      expect(await nota(w)).toBeNull();
      expect(parseFloat(await nota(outro))).toBe(4.5);
    });

    it('LISTA: recruiter também grava o resultado (200)', async () => {
      const enc = await semearEncuadre(await semearVaga(), null);
      const res = await api.put(url(enc), { resultado: 'REPROGRAMAR' }, { headers: recruiter.headers });
      expect(res.status).toBe(200);
      expect((await lerEncuadre(enc)).resultado).toBe('REPROGRAMAR');
    });
  });

  describe('T280 #325 — POST /api/admin/vacancies/:id/resolve-address-review', () => {
    const url = (id: string) => `/api/admin/vacancies/${id}/resolve-address-review`;
    const lerVaga = async (id: string) => (await pool.query(`SELECT patient_address_id FROM job_postings WHERE id = $1`, [id])).rows[0];
    const auditorias = async (id: string) =>
      (await pool.query(`SELECT event_type, field_name, changes, actor_type, actor_label FROM job_posting_audit_log WHERE job_posting_id = $1 AND field_name = 'patient_address_id'`, [id])).rows;

    it('401 sem token; o banco não muda', async () => {
      const pac = await semearPaciente();
      const v = await semearVaga({ patientId: pac.id });
      expect((await api.post(url(v), { patient_address_id: pac.enderecoId })).status).toBe(401);
      expect((await lerVaga(v)).patient_address_id).toBeNull();
    });

    it('400 `Invalid body` (com details) para corpo vazio, os dois campos juntos e patient_address_id que não é UUID', async () => {
      const pac = await semearPaciente();
      const v = await semearVaga({ patientId: pac.id });
      for (const corpo of [{}, { patient_address_id: 'x' }, { patient_address_id: pac.enderecoId, createAddress: { address_formatted: 'a' } }, { createAddress: { address_formatted: '' } }]) {
        const res = await api.post(url(v), corpo, { headers: admin.headers });
        expect(res.status).toBe(400);
        expect(res.data).toMatchObject({ success: false, error: 'Invalid body' });
        expect(res.data.details).toBeDefined();
      }
      expect((await lerVaga(v)).patient_address_id).toBeNull();
    });

    it('404 `Vacancy not found` para vaga inexistente e apagada', async () => {
      const pac = await semearPaciente();
      const inexistente = await api.post(url(UUID_INEXISTENTE), { patient_address_id: pac.enderecoId }, { headers: admin.headers });
      expect(inexistente.status).toBe(404);
      expect(inexistente.data).toEqual({ success: false, error: 'Vacancy not found' });

      const apagada = await semearVaga({ patientId: pac.id });
      await pool.query(`UPDATE job_postings SET deleted_at = now() WHERE id = $1`, [apagada]);
      expect((await api.post(url(apagada), { patient_address_id: pac.enderecoId }, { headers: admin.headers })).status).toBe(404);
    });

    it('200 com patient_address_id do próprio paciente: grava o vínculo e UMA linha de auditoria UPDATED/patient_address_id (HUMAN)', async () => {
      const pac = await semearPaciente();
      const v = await semearVaga({ patientId: pac.id });
      const res = await api.post(url(v), { patient_address_id: pac.enderecoId }, { headers: admin.headers });
      expect(res.status).toBe(200);
      expect(res.data).toEqual({ success: true, data: { id: v, patient_address_id: pac.enderecoId } });
      expect((await lerVaga(v)).patient_address_id).toBe(pac.enderecoId);
      const aud = await auditorias(v);
      expect(aud).toHaveLength(1);
      expect(aud[0]).toMatchObject({ event_type: 'UPDATED', field_name: 'patient_address_id', actor_type: 'HUMAN', actor_label: 'admin_panel' });
      expect(aud[0].changes).toEqual({ before: null, after: pac.enderecoId });
    });

    it('422 `Address does not belong to the vacancy patient` para endereço de OUTRO paciente, arquivado ou inexistente; o vínculo não muda', async () => {
      const pac = await semearPaciente();
      const outro = await semearPaciente();
      const arquivado = (
        await pool.query<{ id: string }>(`INSERT INTO patient_addresses (patient_id, address_formatted, is_default, source, archived_at) VALUES ($1, 'Calle Arquivada 2', false, 'admin_manual', now()) RETURNING id`, [pac.id])
      ).rows[0].id;
      const v = await semearVaga({ patientId: pac.id });
      for (const addr of [outro.enderecoId, arquivado, UUID_INEXISTENTE]) {
        const res = await api.post(url(v), { patient_address_id: addr }, { headers: admin.headers });
        expect(res.status).toBe(422);
        expect(res.data).toEqual({ success: false, error: 'Address does not belong to the vacancy patient' });
      }
      expect((await lerVaga(v)).patient_address_id).toBeNull();
      expect(await auditorias(v)).toHaveLength(0);
    });

    it('200 com createAddress: cria o endereço (source admin_review, lat/lng NULL — geocoder bloqueado, 0 chamada ao Google) e vincula', async () => {
      const pac = await semearPaciente();
      const v = await semearVaga({ patientId: pac.id });
      const res = await api.post(url(v), { createAddress: { address_formatted: 'Calle Nueva 123, CABA', address_raw: 'calle nueva 123' } }, { headers: admin.headers });
      expect(res.status).toBe(200);
      expect(res.data.success).toBe(true);
      const novoId = res.data.data.patient_address_id as string;
      expect(res.data.data).toEqual({ id: v, patient_address_id: novoId });
      const addr = (await pool.query(`SELECT patient_id, address_formatted, address_raw, source, lat, lng, archived_at FROM patient_addresses WHERE id = $1`, [novoId])).rows[0];
      expect(addr).toMatchObject({ patient_id: pac.id, address_formatted: 'Calle Nueva 123, CABA', address_raw: 'calle nueva 123', source: 'admin_review', lat: null, lng: null, archived_at: null });
      expect((await lerVaga(v)).patient_address_id).toBe(novoId);
      expect(await auditorias(v)).toHaveLength(1);
    });

    it('422 `Cannot create address: vacancy has no associated patient` para createAddress em vaga sem paciente; nenhum endereço criado', async () => {
      const v = await semearVaga({ patientId: null });
      const antes = (await pool.query<{ n: number }>(`SELECT count(*)::int AS n FROM patient_addresses WHERE source = 'admin_review'`)).rows[0].n;
      const res = await api.post(url(v), { createAddress: { address_formatted: 'Calle X 1' } }, { headers: admin.headers });
      expect(res.status).toBe(422);
      expect(res.data).toEqual({ success: false, error: 'Cannot create address: vacancy has no associated patient' });
      const depois = (await pool.query<{ n: number }>(`SELECT count(*)::int AS n FROM patient_addresses WHERE source = 'admin_review'`)).rows[0].n;
      expect(depois).toBe(antes);
    });

    it('LISTA: vaga SEM paciente aceita o endereço de QUALQUER paciente (200) — a checagem de dono só roda quando há paciente', async () => {
      const dono = await semearPaciente();
      const v = await semearVaga({ patientId: null });
      const res = await api.post(url(v), { patient_address_id: dono.enderecoId }, { headers: admin.headers });
      expect(res.status).toBe(200);
      expect((await lerVaga(v)).patient_address_id).toBe(dono.enderecoId);
    });

    it('LISTA: vaga sem paciente + UUID de endereço inexistente → 500 `Failed to resolve address review` com `details` = erro de FK do driver', async () => {
      const v = await semearVaga({ patientId: null });
      const res = await api.post(url(v), { patient_address_id: UUID_INEXISTENTE }, { headers: admin.headers });
      expect(res.status).toBe(500);
      expect(res.data).toMatchObject({ success: false, error: 'Failed to resolve address review' });
      expect(String(res.data.details)).toContain('foreign key');
      expect((await lerVaga(v)).patient_address_id).toBeNull();
    });

    it('LISTA: recruiter também resolve (200)', async () => {
      const pac = await semearPaciente();
      const v = await semearVaga({ patientId: pac.id });
      const res = await api.post(url(v), { patient_address_id: pac.enderecoId }, { headers: recruiter.headers });
      expect(res.status).toBe(200);
    });
  });

  describe('T280 #348 — POST /api/admin/vacancies/blocked-applications/:blockedId/promote', () => {
    const url = (id: string) => `/api/admin/vacancies/blocked-applications/${id}/promote`;
    const lerBloqueio = async (id: string) => (await pool.query(`SELECT promoted_at, promoted_wja_id FROM worker_blocked_applications WHERE id = $1`, [id])).rows[0];
    const wjas = async (workerId: string, vagaId: string) =>
      (await pool.query(`SELECT application_funnel_stage, source FROM worker_job_applications WHERE worker_id = $1 AND job_posting_id = $2`, [workerId, vagaId])).rows;

    it('401 sem token', async () => {
      expect((await api.post(url(UUID_INEXISTENTE), {})).status).toBe(401);
    });

    it('400 `blockedId must be a valid UUID` e 404 `Blocked application not found or already promoted`', async () => {
      const ruim = await api.post(url('nao-e-uuid'), {}, { headers: admin.headers });
      expect(ruim.status).toBe(400);
      expect(ruim.data).toEqual({ success: false, error: 'blockedId must be a valid UUID' });

      const inexistente = await api.post(url(UUID_INEXISTENTE), {}, { headers: admin.headers });
      expect(inexistente.status).toBe(404);
      expect(inexistente.data).toEqual({ success: false, error: 'Blocked application not found or already promoted' });
    });

    it('409 `worker_not_eligible` { error, code, reason, data: { blockedId, reasons } } quando o worker ainda é INCOMPLETE_REGISTER; nada é criado', async () => {
      const v = await semearVaga();
      const w = await semearWorker('INCOMPLETE_REGISTER');
      const b = await semearBloqueio(w, v);
      const res = await api.post(url(b), {}, { headers: admin.headers });
      expect(res.status).toBe(409);
      expect(res.data).toEqual({ success: false, error: 'worker_not_eligible', code: 'worker_not_eligible', reason: 'worker_not_eligible', data: { blockedId: b, reasons: { worker_not_eligible: 1 } } });
      expect(await wjas(w, v)).toHaveLength(0);
      expect((await lerBloqueio(b)).promoted_at).toBeNull();
    });

    it('409 `vacancy_invalid` quando a vaga é rascunho (is_draft = true)', async () => {
      const v = await semearVaga({ draft: true });
      const w = await semearWorker('REGISTERED');
      const b = await semearBloqueio(w, v);
      const res = await api.post(url(b), {}, { headers: admin.headers });
      expect(res.status).toBe(409);
      expect(res.data).toMatchObject({ error: 'vacancy_invalid', code: 'vacancy_invalid', reason: 'vacancy_invalid', data: { blockedId: b } });
      expect(await wjas(w, v)).toHaveLength(0);
    });

    it('200 { success, data: { blockedId, promoted: 1 } } com worker REGISTERED + vaga publicada: cria a candidatura (INVITED, source manual) e marca o bloqueio', async () => {
      const v = await semearVaga();
      const w = await semearWorker('REGISTERED');
      const b = await semearBloqueio(w, v);
      const res = await api.post(url(b), {}, { headers: admin.headers });
      expect(res.status).toBe(200);
      expect(res.data).toEqual({ success: true, data: { blockedId: b, promoted: 1 } });
      expect(await wjas(w, v)).toEqual([{ application_funnel_stage: 'INVITED', source: 'manual' }]);
      const bloq = await lerBloqueio(b);
      expect(bloq.promoted_at).not.toBeNull();
      expect(bloq.promoted_wja_id).not.toBeNull();
    });

    it('depois de promovido, o mesmo bloqueio responde 404 `already promoted` e não duplica a candidatura', async () => {
      const v = await semearVaga();
      const w = await semearWorker('REGISTERED');
      const b = await semearBloqueio(w, v);
      expect((await api.post(url(b), {}, { headers: admin.headers })).status).toBe(200);
      const de_novo = await api.post(url(b), {}, { headers: admin.headers });
      expect(de_novo.status).toBe(404);
      expect(de_novo.data.error).toBe('Blocked application not found or already promoted');
      expect(await wjas(w, v)).toHaveLength(1);
    });

    it('LISTA: recruiter também promove (200)', async () => {
      const v = await semearVaga();
      const w = await semearWorker('REGISTERED');
      const b = await semearBloqueio(w, v);
      const res = await api.post(url(b), {}, { headers: recruiter.headers });
      expect(res.status).toBe(200);
    });
  });

  describe('T280 #350 — POST /api/admin/vacancies/blocked-applications/:blockedId/restore', () => {
    const url = (id: string) => `/api/admin/vacancies/blocked-applications/${id}/restore`;
    const lerBloqueio = async (id: string) => (await pool.query(`SELECT dismissed_at, dismissed_reason FROM worker_blocked_applications WHERE id = $1`, [id])).rows[0];

    it('401 sem token', async () => {
      expect((await api.post(url(UUID_INEXISTENTE), {})).status).toBe(401);
    });

    it('400 `blockedId must be a valid UUID` e 404 `Blocked application not found`', async () => {
      const ruim = await api.post(url('nao-e-uuid'), {}, { headers: admin.headers });
      expect(ruim.status).toBe(400);
      expect(ruim.data).toEqual({ success: false, error: 'blockedId must be a valid UUID' });
      const inexistente = await api.post(url(UUID_INEXISTENTE), {}, { headers: admin.headers });
      expect(inexistente.status).toBe(404);
      expect(inexistente.data).toEqual({ success: false, error: 'Blocked application not found' });
    });

    it('200 { success, data: { blockedId } } limpa dismissed_at e dismissed_reason', async () => {
      const v = await semearVaga();
      const w = await semearWorker('INCOMPLETE_REGISTER');
      const b = await semearBloqueio(w, v, true);
      expect((await lerBloqueio(b)).dismissed_at).not.toBeNull();
      const res = await api.post(url(b), {}, { headers: admin.headers });
      expect(res.status).toBe(200);
      expect(res.data).toEqual({ success: true, data: { blockedId: b } });
      expect(await lerBloqueio(b)).toEqual({ dismissed_at: null, dismissed_reason: null });
    });

    it('LISTA: restaurar um bloqueio que nunca foi dispensado também responde 200 (no-op de dado)', async () => {
      const v = await semearVaga();
      const w = await semearWorker('INCOMPLETE_REGISTER');
      const b = await semearBloqueio(w, v, false);
      const res = await api.post(url(b), {}, { headers: admin.headers });
      expect(res.status).toBe(200);
      expect(await lerBloqueio(b)).toEqual({ dismissed_at: null, dismissed_reason: null });
    });

    it('409 `VACANCY_DE_BAJA_READ_ONLY` quando a vaga do bloqueio foi dada de baja; o bloqueio continua dispensado', async () => {
      const v = await semearVaga({ status: 'DE_BAJA' });
      const w = await semearWorker('INCOMPLETE_REGISTER');
      const b = await semearBloqueio(w, v, true);
      const res = await api.post(url(b), {}, { headers: admin.headers });
      expect(res.status).toBe(409);
      expect(res.data.code).toBe('VACANCY_DE_BAJA_READ_ONLY');
      expect((await lerBloqueio(b)).dismissed_at).not.toBeNull();
    });

    it('LISTA: recruiter também restaura (200)', async () => {
      const v = await semearVaga();
      const w = await semearWorker('INCOMPLETE_REGISTER');
      const b = await semearBloqueio(w, v, true);
      const res = await api.post(url(b), {}, { headers: recruiter.headers });
      expect(res.status).toBe(200);
    });
  });
});
