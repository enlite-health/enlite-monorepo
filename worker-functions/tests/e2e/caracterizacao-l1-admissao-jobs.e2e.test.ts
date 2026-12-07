/**
 * Caracterização L1 (patient-service) — grupo ADMISSÃO + JOBS INTERNOS (5 rotas; T280 nº 140, 410, 412, 422, 432; card #72, T283).
 *
 *   140 POST /api/admin/patients/:id/admission-appointments/:apptId/summary-retry   (botão "Reintentar resumen")
 *   410 POST /api/internal/jobs/admission-chrome-report                             (relatório diário do Chrome; X-Internal-Secret)
 *   412 POST /api/internal/jobs/admission-live                                      (job de 1 min da reunião ao vivo; X-Internal-Secret)
 *   422 POST /api/internal/reminders/admission-30min                                (lembrete de 30 min; entregue pelo Cloud Tasks)
 *   432 POST /api/public/v1/admission/book                                          (reserva pública de horário)
 *
 * (a rota 409 `POST /api/internal/itinerary/daily` já é caracterizada ponta a ponta por `069-rotina-diaria.e2e.test.ts` — HTTP real,
 *  banco real, com prova de e-mail `SKIPPED_TEST` — e não é duplicada aqui: rodar a rotina de novo gastaria o "dia" dos destinatários.)
 *
 * HTTP real contra a API da stack de teste, Postgres real. As portas externas da admissão (Meet, Tactiq, Chrome, Calendar, GCS, Vertex)
 * são os DUBLÊS em memória do container (`NODE_ENV=test`: `admissionExternals`; calendário `ADMISSION_CALENDAR_DOUBLE=unavailable`) e o
 * resto da rede de terceiros é bloqueado por `extra_hosts` + o passo de CI "rede bloqueada". Por isso:
 *   - 422 e 140 só percorrem ramos que NUNCA chegam ao WhatsApp/Tactiq/Vertex: reunião `cancelled` (pula antes de resolver o conteúdo) e
 *     paciente `is_test` (o gate sintético vem ANTES de consentimento/telefone/template). A prova é a linha em `admission_messages`
 *     (`status = cancelled | skipped_test`, nunca `sent`) e a resposta `sent:false`.
 *   - 140 não percorre o ramo `run_now` (ele importaria o resumo: Tactiq + Vertex); esse ramo é coberto pelos harnesses em processo
 *     (`helpers/admissionRetryHarness.ts`) com dublês observáveis.
 *   - 432 não chega ao Google Calendar: sem `ADMISSION_CALENDAR_ID_AR` a reserva falha antes (500), e nada é gravado.
 *   - 410/412 só afirmam a FORMA do resumo (contadores): o valor depende do que outros testes deixaram no banco compartilhado.
 *
 * LISTA (comportamento gravado como está, sem conserto):
 *   - 422 com `appointmentId` malformado devolve 500 (o `WHERE id = $1` estoura no cast uuid): deveria ser 400.
 *   - 422 chamado 2x para a mesma reunião responde `already_sent` mesmo quando a 1ª rodada NÃO enviou nada (a reivindicação
 *     `(appointment, kind, attempt)` fica gravada também no pulo) — o motivo `already_sent` mente nesse caso.
 *   - 422 e 140 não validam o corpo/parâmetros por zod (422 lê `req.body` cru).
 *   - 432 é pública e devolve 500 `Failed to book slot` quando a agenda não está configurada, ANTES de olhar o paciente (um paciente
 *     inexistente também sai 500, não 404 `PATIENT_NOT_FOUND`); o limite é 10 pedidos/min por IP (429 `Too many requests`).
 *   - 140 usa o MESMO `code` (`SUMMARY_RETRY_NOT_ALLOWED`) para os 3 motivos de recusa; só a mensagem (`error`) os distingue.
 */
import { randomUUID } from 'crypto';
import { Pool } from 'pg';
import { staffAuth } from './helpers/staffAuth';
import { clienteApi, headersInternos, novoPool, UUID_INEXISTENTE } from './helpers/caracterizacaoL1';

const TAG = `crl1-ad-${Date.now()}`;
const DIA = 24 * 60 * 60 * 1000;

/** Segunda-feira às 10:00 (-03:00) a pelo menos 30 dias à frente: sempre futura, sem relógio fixo no código. */
function proximaSegunda10h(): string {
  const d = new Date(Date.now() + 30 * DIA);
  while (d.getUTCDay() !== 1) d.setTime(d.getTime() + DIA);
  return `${d.toISOString().slice(0, 10)}T10:00:00-03:00`;
}

describe('L1 · admissão + jobs internos — 5 rotas (caracterização pela borda)', () => {
  const api = clienteApi();
  let pool: Pool;
  let admin: Awaited<ReturnType<typeof staffAuth>>;
  let recruiter: Awaited<ReturnType<typeof staffAuth>>;
  let seq = 0;

  async function semearPaciente(sufixo: string): Promise<string> {
    const id = randomUUID();
    await pool.query(
      `INSERT INTO patients (id, clickup_task_id, first_name, last_name, country, status, is_test)
       VALUES ($1, $2, 'Crl1Admissao', 'Sintetico', 'AR', 'ACTIVE', true)`,
      [id, `${TAG}-${sufixo}`],
    );
    return id;
  }

  /** Reunião sintética. `diasAFrente` evita colisão do índice único (host × início) das reuniões `booked`. */
  async function semearReuniao(patientId: string, status: string, importStatus: string | null, diasAFrente: number): Promise<string> {
    seq += 1;
    const inicio = new Date(Date.now() + (30 + diasAFrente + seq) * DIA);
    const { rows } = await pool.query<{ id: string }>(
      `INSERT INTO admission_appointments (patient_id, country, host_email, host_display_name, slot_start, slot_end, status, import_status)
       VALUES ($1, 'AR', $2, 'Operadora Sintetica', $3, $4, $5, $6) RETURNING id`,
      [patientId, `${TAG}-op${seq}@example.test`, inicio, new Date(inicio.getTime() + 30 * 60 * 1000), status, importStatus],
    );
    return rows[0].id;
  }

  /** Reunião sintética DENTRO da janela ativa do job de 1 min (início 5 min atrás, fim em 25 min), com código ADM (`^ADM-[0-9A-Z]{6}$`). */
  async function semearReuniaoNaJanela(patientId: string, status: string): Promise<string> {
    seq += 1;
    const inicio = new Date(Date.now() - 5 * 60 * 1000);
    const code = `ADM-${randomUUID().replace(/-/g, '').slice(0, 6).toUpperCase()}`;
    const { rows } = await pool.query<{ id: string }>(
      `INSERT INTO admission_appointments (patient_id, country, host_email, host_display_name, slot_start, slot_end, status, admission_code)
       VALUES ($1, 'AR', $2, 'Operadora Sintetica', $3, $4, $5, $6) RETURNING id`,
      [patientId, `${TAG}-win${seq}@example.test`, inicio, new Date(inicio.getTime() + 30 * 60 * 1000), status, code],
    );
    return rows[0].id;
  }

  const eventos = async (apptId: string): Promise<number> =>
    (await pool.query<{ n: number }>(`SELECT count(*)::int AS n FROM admission_events WHERE appointment_id = $1`, [apptId])).rows[0].n;
  const mensagens = async (apptId: string): Promise<Array<{ kind: string; attempt: number; status: string }>> =>
    (await pool.query(`SELECT kind, attempt, status FROM admission_messages WHERE appointment_id = $1 ORDER BY attempt`, [apptId])).rows;

  beforeAll(async () => {
    pool = novoPool();
    admin = await staffAuth('crl1-ad-admin', 'admin');
    recruiter = await staffAuth('crl1-ad-recruiter', 'recruiter');
  });

  afterAll(async () => {
    const pats = `SELECT id FROM patients WHERE clickup_task_id LIKE $1`;
    await pool.query(`DELETE FROM admission_appointments WHERE patient_id IN (${pats})`, [`${TAG}%`]); // admission_messages/events caem em cascata
    await pool.query(`DELETE FROM patients WHERE clickup_task_id LIKE $1`, [`${TAG}%`]);
    await pool.end();
  });

  // ── 140 POST .../admission-appointments/:apptId/summary-retry ─────────────────────────────────────────────────────

  describe('#140 POST /api/admin/patients/:id/admission-appointments/:apptId/summary-retry', () => {
    const url = (patientId: string, apptId: string): string => `/api/admin/patients/${patientId}/admission-appointments/${apptId}/summary-retry`;

    it('409 `SUMMARY_RETRY_NOT_ALLOWED` (sem escrita) quando a reunião não admite nova rodada: cancelada, resumo já pronto ou importação terminal', async () => {
      const patientId = await semearPaciente('retry');
      const casos: Array<[string, string, string]> = [
        ['cancelled', 'pending', 'appointment_not_booked'],
        ['booked', 'done', 'already_done'],
        ['booked', 'expired', 'import_terminal'],
      ];
      for (const [status, importStatus, quando] of casos) {
        const apptId = await semearReuniao(patientId, status, importStatus, 1);
        const res = await api.post(url(patientId, apptId), {}, { headers: admin.headers });

        expect([res.status, res.data]).toEqual([
          409,
          { success: false, error: `Summary retry not allowed: ${quando}`, code: 'SUMMARY_RETRY_NOT_ALLOWED' },
        ]);
        const depois = await pool.query(`SELECT status, import_status FROM admission_appointments WHERE id = $1`, [apptId]);
        expect([quando, depois.rows[0]]).toEqual([quando, { status, import_status: importStatus }]);
        expect(await eventos(apptId)).toBe(0);
      }
    });

    it('404 para reunião inexistente e para reunião de OUTRO paciente (nada vaza); 400 `Invalid params` para ids fora de UUID', async () => {
      const dono = await semearPaciente('retry-dono');
      const outro = await semearPaciente('retry-outro');
      const apptId = await semearReuniao(dono, 'cancelled', 'pending', 2);

      const inexistente = await api.post(url(dono, UUID_INEXISTENTE), {}, { headers: admin.headers });
      expect([inexistente.status, inexistente.data.success]).toEqual([404, false]);
      const deOutro = await api.post(url(outro, apptId), {}, { headers: admin.headers });
      expect([deOutro.status, deOutro.data.success]).toEqual([404, false]);

      const ruim = await api.post(url(dono, 'nao-e-uuid'), {}, { headers: admin.headers });
      expect([ruim.status, ruim.data]).toEqual([400, { success: false, error: 'Invalid params' }]);
      expect(await eventos(apptId)).toBe(0);
    });

    it('401 sem token; 403 para recrutador (só admin) — nenhum dos dois grava', async () => {
      const patientId = await semearPaciente('retry-guard');
      const apptId = await semearReuniao(patientId, 'cancelled', 'pending', 3);
      expect((await api.post(url(patientId, apptId), {})).status).toBe(401);
      const recr = await api.post(url(patientId, apptId), {}, { headers: recruiter.headers });
      expect(recr.status).toBe(403);
      expect(recr.data).toMatchObject({ success: false });
      expect(await eventos(apptId)).toBe(0);
    });
  });

  // ── 410 POST /api/internal/jobs/admission-chrome-report ───────────────────────────────────────────────────────────

  describe('#410 POST /api/internal/jobs/admission-chrome-report', () => {
    const url = '/api/internal/jobs/admission-chrome-report';

    it('200 `{ success, data }` com os 9 contadores do relatório (só números e `status`/`policy`, nunca e-mail nem id), pelos dublês do Chrome', async () => {
      const res = await api.post(url, {}, { headers: headersInternos });

      expect(res.status).toBe(200);
      expect(res.data.success).toBe(true);
      const d = res.data.data;
      expect(Object.keys(d).sort()).toEqual(['ausente', 'desativada', 'instalada', 'notified', 'policy', 'rosterHosts', 'sem_relatorio', 'status', 'transitions']);
      expect(['ok', 'unavailable']).toContain(d.status);
      expect(['applied', 'absent', 'unknown', 'unchecked']).toContain(d.policy);
      for (const k of ['rosterHosts', 'instalada', 'ausente', 'desativada', 'sem_relatorio', 'transitions', 'notified']) expect(typeof d[k]).toBe('number');
    });

    it('403 sem `X-Internal-Secret` ou com segredo errado; staff não substitui o segredo', async () => {
      expect((await api.post(url, {})).status).toBe(403);
      expect((await api.post(url, {}, { headers: { 'X-Internal-Secret': 'segredo-errado' } })).status).toBe(403);
    });
  });

  // ── 412 POST /api/internal/jobs/admission-live ────────────────────────────────────────────────────────────────────

  describe('#412 POST /api/internal/jobs/admission-live', () => {
    const url = '/api/internal/jobs/admission-live';

    it('200 `{ success, data }` com os 15 contadores da rodada (candidatas, efeitos e pulos), pelos dublês do Meet', async () => {
      const res = await api.post(url, {}, { headers: headersInternos });

      expect(res.status).toBe(200);
      expect(res.data.success).toBe(true);
      const d = res.data.data;
      expect(Object.keys(d).sort()).toEqual([
        'applied', 'candidates', 'endedEarly', 'ended', 'errors', 'noMeetLink', 'reopened', 'reopenedAfterSummary', 'scopeMissing',
        'skippedImporting', 'skippedLocked', 'skippedTest', 'started', 'transient', 'waiting',
      ].sort());
      for (const v of Object.values(d)) expect(typeof v).toBe('number');
    });

    it('a fila do job é `status = booked`: reunião `booked` na janela ativa vira candidata (e cai no gate sintético); a gêmea `cancelled` fica FORA; 403 sem segredo', async () => {
      const rodar = async (): Promise<{ candidates: number; skippedTest: number }> => {
        const res = await api.post(url, {}, { headers: headersInternos });
        expect(res.status).toBe(200);
        return res.data.data;
      };
      const patientId = await semearPaciente('live');
      const base = await rodar();

      // Gêmea: idêntica ao controle (código ADM, dentro da janela) EXCETO o status. Só o filtro `status = 'booked'` a deixa de fora.
      const gemea = await semearReuniaoNaJanela(patientId, 'cancelled');
      const comGemea = await rodar();
      expect([comGemea.candidates, comGemea.skippedTest]).toEqual([base.candidates, base.skippedTest]);

      // Controle: `booked`. Entra na fila; como o paciente é `is_test`, `admissionRealm` o barra ANTES de qualquer porta (`skippedTest`,
      // sem Meet, sem WhatsApp, sem evento). O deslocamento de +1 nos dois contadores é a prova de que ele foi lido.
      const controle = await semearReuniaoNaJanela(patientId, 'booked');
      const comControle = await rodar();
      expect([comControle.candidates, comControle.skippedTest]).toEqual([base.candidates + 1, base.skippedTest + 1]);
      expect([await eventos(gemea), await eventos(controle)]).toEqual([0, 0]);
      expect((await api.post(url, {})).status).toBe(403);
    });
  });

  // ── 422 POST /api/internal/reminders/admission-30min ──────────────────────────────────────────────────────────────

  describe('#422 POST /api/internal/reminders/admission-30min', () => {
    const url = '/api/internal/reminders/admission-30min';
    const lembrar = (appointmentId: unknown) => api.post(url, { appointmentId }, { headers: headersInternos });

    it('200 `{ status:ok, sent:false, reason:status_cancelled }` para reunião cancelada: nada é enviado e a reivindicação fica em `cancelled`', async () => {
      const patientId = await semearPaciente('lembrete-cancelada');
      const apptId = await semearReuniao(patientId, 'cancelled', null, 5);

      const res = await lembrar(apptId);

      expect(res.status).toBe(200);
      expect(res.data).toEqual({ status: 'ok', sent: false, reason: 'status_cancelled' });
      expect(await mensagens(apptId)).toEqual([{ kind: 'reminder_30min', attempt: 0, status: 'cancelled' }]);
    });

    it('200 `reason:test_patient` para paciente `is_test` com reunião `booked`: o gate sintético vem antes de consentimento/telefone — nenhum WhatsApp', async () => {
      const patientId = await semearPaciente('lembrete-teste');
      const apptId = await semearReuniao(patientId, 'booked', null, 6);

      const res = await lembrar(apptId);

      expect(res.status).toBe(200);
      expect(res.data).toEqual({ status: 'ok', sent: false, reason: 'test_patient' });
      expect(await mensagens(apptId)).toEqual([{ kind: 'reminder_30min', attempt: 0, status: 'skipped_test' }]);
    });

    it('2ª chamada da mesma reunião: `reason:already_sent` mesmo sem ter enviado nada (LISTA) e nenhuma linha nova', async () => {
      const patientId = await semearPaciente('lembrete-duplo');
      const apptId = await semearReuniao(patientId, 'cancelled', null, 7);
      expect((await lembrar(apptId)).data.reason).toBe('status_cancelled');

      const segunda = await lembrar(apptId);

      expect(segunda.status).toBe(200);
      expect(segunda.data).toEqual({ status: 'ok', sent: false, reason: 'already_sent' });
      expect(await mensagens(apptId)).toHaveLength(1);
    });

    it('200 `reason:not_found` para reunião que não existe; 400 `Missing appointmentId` sem o campo; 500 genérico para id malformado (LISTA)', async () => {
      const inexistente = await lembrar(UUID_INEXISTENTE);
      expect([inexistente.status, inexistente.data]).toEqual([200, { status: 'ok', sent: false, reason: 'not_found' }]);

      const semCampo = await api.post(url, {}, { headers: headersInternos });
      expect([semCampo.status, semCampo.data]).toEqual([400, { error: 'Missing appointmentId' }]);

      const malformado = await lembrar('nao-e-uuid');
      expect([malformado.status, malformado.data]).toEqual([500, { error: 'Internal server error' }]);
    });

    it('403 sem `X-Internal-Secret` ou com segredo errado (a Cloud Task entrega com o segredo)', async () => {
      expect((await api.post(url, { appointmentId: UUID_INEXISTENTE })).status).toBe(403);
      expect((await api.post(url, { appointmentId: UUID_INEXISTENTE }, { headers: { 'X-Internal-Secret': 'segredo-errado' } })).status).toBe(403);
    });
  });

  // ── 432 POST /api/public/v1/admission/book ────────────────────────────────────────────────────────────────────────

  describe('#432 POST /api/public/v1/admission/book', () => {
    const url = '/api/public/v1/admission/book';
    const valido = (): Record<string, unknown> => ({ patientId: randomUUID(), slotStartISO: proximaSegunda10h(), country: 'AR' });

    it('400 `Invalid body` com `details` do zod (sem login): corpo vazio, campo extra (`.strict()`), país fora de AR|BR, paciente que não é UUID', async () => {
      const corpos: unknown[] = [{}, { ...valido(), extra: 1 }, { ...valido(), country: 'US' }, { ...valido(), patientId: 'x' }];
      for (const body of corpos) {
        const res = await api.post(url, body);
        expect(res.status).toBe(400);
        expect(res.data).toMatchObject({ success: false, error: 'Invalid body' });
        expect(res.data.details).toHaveProperty('fieldErrors');
      }
    });

    it('corpo válido em stack SEM agenda de admissão configurada = 500 `Failed to book slot` (LISTA: nem chega a olhar o paciente) e nada é gravado', async () => {
      const body = valido();
      const antes = (await pool.query<{ n: number }>(`SELECT count(*)::int AS n FROM admission_appointments WHERE patient_id = $1`, [body.patientId])).rows[0].n;

      const res = await api.post(url, body);

      expect([res.status, res.data]).toEqual([500, { success: false, error: 'Failed to book slot' }]);
      const depois = (await pool.query<{ n: number }>(`SELECT count(*)::int AS n FROM admission_appointments WHERE patient_id = $1`, [body.patientId])).rows[0].n;
      expect([antes, depois]).toEqual([0, 0]);
    });
  });
});
