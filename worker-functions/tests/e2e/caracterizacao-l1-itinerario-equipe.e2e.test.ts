/**
 * Caracterização L1 (patient-service) — grupo ITINERÁRIO + EQUIPE DO SERVIÇO (11 rotas; T280 nº 156, 157, 161, 162, 164, 167,
 * 173, 174, 175, 176, 177; card #72, T283).
 *
 *   161 POST  .../contracted-services/:sid/itinerary/slots                       (abrir faixa)
 *   162 PATCH .../contracted-services/:sid/itinerary/slots/:slotId               (trocar a chave da faixa: fecha a velha, abre a nova)
 *   164 POST  .../contracted-services/:sid/itinerary/slots/:slotId/end           (encerrar a faixa)
 *   157 POST  .../contracted-services/:sid/itinerary/allocations/:allocationId/absences   (registrar ausência pontual)
 *   156 PATCH .../contracted-services/:sid/itinerary/absences/:absenceId/substitute       (pôr/tirar substituto)
 *   167 GET   .../contracted-services/:sid/substitution-requests                 (aba "Sustituciones")
 *   173 GET   .../contracted-services/:sid/team                                  (equipe: selected / inService / rejected)
 *   174 GET   .../contracted-services/:sid/team/:workerId/contact                (histórico de contato)
 *   175 POST  .../contracted-services/:sid/team/:workerId/contact                (registrar contato)
 *   176 POST  .../contracted-services/:sid/team/reject                           (rejeitar candidato do serviço)
 *   177 POST  .../contracted-services/:sid/team/revert                           (desfazer rejeição)
 *   (todas sob `/api/admin/patients/:id`)
 *
 * Caminhos completos citados (a trava `servedBy` da T285 procura `METHOD /caminho` neste cabeçalho):
 *   PATCH /api/admin/patients/:id/contracted-services/:sid/itinerary/slots/:slotId
 *   POST /api/admin/patients/:id/contracted-services/:sid/itinerary/slots/:slotId/end
 *   POST /api/admin/patients/:id/contracted-services/:sid/itinerary/allocations/:allocationId/absences
 *   PATCH /api/admin/patients/:id/contracted-services/:sid/itinerary/absences/:absenceId/substitute
 *   GET /api/admin/patients/:id/contracted-services/:sid/team/:workerId/contact
 *   POST /api/admin/patients/:id/contracted-services/:sid/team/:workerId/contact
 *   POST /api/admin/patients/:id/contracted-services/:sid/team/revert
 *
 * HTTP real contra a API da stack de teste (token mock de staff), Postgres real, nenhum mock de dado. A massa nasce em
 * `seedB2` (paciente/serviço/faixa/vaga/prestadores sintéticos, prefixo `crl1-it-`) e a limpeza é a `limparB2`.
 *
 * Efeito para fora: NENHUM. Estas 11 rotas só leem/gravam Postgres (nenhum cliente HTTP, nenhuma fila, nenhum WhatsApp). O
 * `emitirTrilhaDeContato` grava a trilha de acesso a contato no próprio banco/log, não chama canal. O nome do prestador sintético
 * nem existe (sem `first_name_encrypted`), e o KMS em NODE_ENV=test é passthrough.
 *
 * LISTA (comportamento gravado como está, sem conserto):
 *   - 164 e 162 usam `hoje` do país do paciente (America/Argentina/Buenos_Aires) e FECHAM a vigência em `hoje`: uma faixa aberta
 *     no mesmo dia e encerrada some como `valid = empty` ("anulada"), sem linha de histórico visível na API.
 *   - 157 cria o pedido de substituição (cabeçalho) ANTES de inserir a ausência; se a ausência falhar (409/422) a transação
 *     inteira desfaz (provado por contagem). O 500 de motivo desconhecido só é evitado porque o catálogo é lido no meio da transação.
 *   - 175 é append-only e aceita `contacted:false` repetido sem limite (cada POST = 1 linha; não há idempotência).
 *   - 176 devolve 200 com a equipe recalculada (corpo completo), mas 177 sobre quem nunca foi rejeitado devolve 422 e não 404.
 */
import { Pool } from 'pg';
import { staffAuth } from './helpers/staffAuth';
import { seedB2, limparB2, hojeAr, somaDias, proximoDia, type SeedB2 } from './helpers/seedItinerarioB2';
import { clienteApi, novoPool, UUID_INEXISTENTE, UUID_RE } from './helpers/caracterizacaoL1';

const TAG = `crl1-it-${Date.now()}`;
const MOTIVO = 'DESISTENCIA_DO_PRESTADOR';

describe('L1 · itinerário + equipe do serviço — 11 rotas (caracterização pela borda)', () => {
  const api = clienteApi();
  let pool: Pool;
  let admin: Awaited<ReturnType<typeof staffAuth>>;
  let hoje: string;
  let sPost: SeedB2;
  let sPatch: SeedB2;
  let sEnd: SeedB2;
  let sAloc: SeedB2;
  let sAbs: SeedB2;
  let sTeam: SeedB2;

  const base = (s: SeedB2): string => `/api/admin/patients/${s.patientId}/contracted-services/${s.serviceId}`;
  const h = (): { headers: Record<string, string> } => ({ headers: admin.headers });

  const slotsVigentes = async (s: SeedB2): Promise<number> =>
    (await pool.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM patient_itinerary_slot WHERE contracted_service_id = $1 AND valid @> $2::date`,
      [s.serviceId, hoje],
    )).rows[0].n;

  const contar = async (sql: string, params: unknown[]): Promise<number> =>
    (await pool.query<{ n: number }>(sql, params)).rows[0].n;

  beforeAll(async () => {
    pool = novoPool();
    admin = await staffAuth('crl1-it-admin', 'admin');
    hoje = await hojeAr(pool);
    const opts = { schedule: 'ONE' as const, providersNeeded: 1 };
    sPost = await seedB2(pool, `${TAG}-post`, { ...opts, titularesSeg: 0 });
    sPatch = await seedB2(pool, `${TAG}-patch`, { ...opts, titularesSeg: 0 });
    sEnd = await seedB2(pool, `${TAG}-end`, { ...opts, titularesSeg: 0 });
    sAloc = await seedB2(pool, `${TAG}-aloc`, { ...opts, titularesSeg: 1 });
    sAbs = await seedB2(pool, `${TAG}-abs`, { ...opts, titularesSeg: 1, selecionados: 2 });
    sTeam = await seedB2(pool, `${TAG}-team`, { ...opts, titularesSeg: 1, selecionados: 2 });
  });

  afterAll(async () => {
    await pool.query(
      `DELETE FROM service_team_contact_log
        WHERE service_id IN (SELECT id FROM patient_contracted_services
                              WHERE patient_id IN (SELECT id FROM patients WHERE clickup_task_id LIKE $1))`,
      [`${TAG}%`],
    );
    await limparB2(pool, TAG);
  });

  // ── 161 POST .../itinerary/slots ──────────────────────────────────────────────────────────────────────────────────

  describe('#161 POST .../itinerary/slots', () => {
    it('201 `{ success, data: { id, weekday, startTime, durationMinutes, endTime } }`; o fim é derivado (início + duração) e a faixa nasce vigente', async () => {
      const antes = await slotsVigentes(sPost);
      const res = await api.post(`${base(sPost)}/itinerary/slots`, { weekday: 2, startTime: '14:00', durationMinutes: 60 }, h());

      expect(res.status).toBe(201);
      expect(res.data.success).toBe(true);
      expect(Object.keys(res.data.data).sort()).toEqual(['durationMinutes', 'endTime', 'id', 'startTime', 'weekday']);
      expect(res.data.data).toMatchObject({ weekday: 2, startTime: '14:00', durationMinutes: 60, endTime: '15:00' });
      expect(res.data.data.id).toMatch(UUID_RE);
      expect(await slotsVigentes(sPost)).toBe(antes + 1);
      const row = await pool.query(
        `SELECT weekday, to_char(start_time,'HH24:MI') AS st, duration_minutes, lower(valid)::text AS desde, upper_inf(valid) AS aberta
           FROM patient_itinerary_slot WHERE id = $1`,
        [res.data.data.id],
      );
      expect(row.rows[0]).toEqual({ weekday: 2, st: '14:00', duration_minutes: 60, desde: hoje, aberta: true });
    });

    it('409 SLOT_ALREADY_EXISTS para a mesma chave já vigente e 409 SLOT_OVERLAP para faixa que cruza outra do serviço; nada grava', async () => {
      const antes = await slotsVigentes(sPost);
      const igual = await api.post(`${base(sPost)}/itinerary/slots`, { weekday: 1, startTime: '08:00', durationMinutes: 240 }, h());
      expect(igual.status).toBe(409);
      expect(igual.data).toEqual({ success: false, code: 'SLOT_ALREADY_EXISTS' });

      const cruza = await api.post(`${base(sPost)}/itinerary/slots`, { weekday: 1, startTime: '09:00', durationMinutes: 60 }, h());
      expect(cruza.status).toBe(409);
      expect(cruza.data).toEqual({ success: false, code: 'SLOT_OVERLAP' });
      expect(await slotsVigentes(sPost)).toBe(antes);
    });

    it('400 `Invalid body` (sem escrita): campo desconhecido (`.strict()` — o fim nunca entra), hora fora de HH:MM, dia 7, duração 0 ou 1441', async () => {
      const antes = await slotsVigentes(sPost);
      const corpos = [
        { weekday: 3, startTime: '10:00', durationMinutes: 60, endTime: '11:00' },
        { weekday: 3, startTime: '8:00', durationMinutes: 60 },
        { weekday: 7, startTime: '10:00', durationMinutes: 60 },
        { weekday: 3, startTime: '10:00', durationMinutes: 0 },
        { weekday: 3, startTime: '10:00', durationMinutes: 1441 },
        {},
      ];
      for (const body of corpos) {
        const res = await api.post(`${base(sPost)}/itinerary/slots`, body, h());
        expect(res.status).toBe(400);
        expect(res.data).toEqual({ success: false, error: 'Invalid body' });
      }
      expect(await slotsVigentes(sPost)).toBe(antes);
    });

    it('400 `Invalid params` para sid fora de UUID; 404 NOT_FOUND para serviço inexistente e para serviço de OUTRO paciente', async () => {
      const ruim = await api.post(`/api/admin/patients/${sPost.patientId}/contracted-services/nao-e-uuid/itinerary/slots`, { weekday: 3, startTime: '10:00', durationMinutes: 60 }, h());
      expect(ruim.status).toBe(400);
      expect(ruim.data).toEqual({ success: false, error: 'Invalid params' });

      const inexistente = await api.post(`/api/admin/patients/${sPost.patientId}/contracted-services/${UUID_INEXISTENTE}/itinerary/slots`, { weekday: 3, startTime: '10:00', durationMinutes: 60 }, h());
      expect([inexistente.status, inexistente.data]).toEqual([404, { success: false, code: 'NOT_FOUND' }]);

      const outro = await api.post(`/api/admin/patients/${sPatch.patientId}/contracted-services/${sPost.serviceId}/itinerary/slots`, { weekday: 3, startTime: '10:00', durationMinutes: 60 }, h());
      expect([outro.status, outro.data]).toEqual([404, { success: false, code: 'NOT_FOUND' }]);
    });

    it('401 sem token', async () => {
      const res = await api.post(`${base(sPost)}/itinerary/slots`, { weekday: 3, startTime: '10:00', durationMinutes: 60 });
      expect(res.status).toBe(401);
    });
  });

  // ── 162 PATCH .../itinerary/slots/:slotId ─────────────────────────────────────────────────────────────────────────

  describe('#162 PATCH .../itinerary/slots/:slotId', () => {
    it('200 troca a chave: FECHA a faixa velha em `hoje` e ABRE outra (id novo, endTime derivado); a velha deixa de ser vigente', async () => {
      const antes = await slotsVigentes(sPatch);
      const res = await api.patch(`${base(sPatch)}/itinerary/slots/${sPatch.slotSegId}`, { weekday: 3, startTime: '10:00', durationMinutes: 90 }, h());

      expect(res.status).toBe(200);
      expect(res.data.success).toBe(true);
      expect(res.data.data).toMatchObject({ weekday: 3, startTime: '10:00', durationMinutes: 90, endTime: '11:30' });
      expect(res.data.data.id).toMatch(UUID_RE);
      expect(res.data.data.id).not.toBe(sPatch.slotSegId);
      expect(await slotsVigentes(sPatch)).toBe(antes);
      const velha = await pool.query(`SELECT upper(valid)::text AS ate FROM patient_itinerary_slot WHERE id = $1`, [sPatch.slotSegId]);
      expect(velha.rows[0].ate).toBe(hoje);
      const nova = await pool.query(`SELECT lower(valid)::text AS desde, upper_inf(valid) AS aberta FROM patient_itinerary_slot WHERE id = $1`, [res.data.data.id]);
      expect(nova.rows[0]).toEqual({ desde: hoje, aberta: true });
    });

    it('422 SLOT_INACTIVE ao mexer na faixa que acabou de ser fechada; 404 NOT_FOUND para faixa inexistente', async () => {
      const velha = await api.patch(`${base(sPatch)}/itinerary/slots/${sPatch.slotSegId}`, { weekday: 4, startTime: '10:00', durationMinutes: 60 }, h());
      expect([velha.status, velha.data]).toEqual([422, { success: false, code: 'SLOT_INACTIVE' }]);

      const nenhuma = await api.patch(`${base(sPatch)}/itinerary/slots/${UUID_INEXISTENTE}`, { weekday: 4, startTime: '10:00', durationMinutes: 60 }, h());
      expect([nenhuma.status, nenhuma.data]).toEqual([404, { success: false, code: 'NOT_FOUND' }]);
    });

    it('chave igual à da própria faixa: 200 com a MESMA faixa e nada muda (sem fechar/abrir); chave que já é de OUTRA faixa vigente: 409 SLOT_ALREADY_EXISTS', async () => {
      const criada = await api.post(`${base(sPatch)}/itinerary/slots`, { weekday: 5, startTime: '09:00', durationMinutes: 60 }, h());
      expect(criada.status).toBe(201);
      const outra = await api.post(`${base(sPatch)}/itinerary/slots`, { weekday: 6, startTime: '09:00', durationMinutes: 60 }, h());
      expect(outra.status).toBe(201);
      const antes = await slotsVigentes(sPatch);

      const igual = await api.patch(`${base(sPatch)}/itinerary/slots/${criada.data.data.id}`, { weekday: 5, startTime: '09:00', durationMinutes: 60 }, h());
      expect(igual.status).toBe(200);
      expect(igual.data.data).toEqual(criada.data.data);

      const colide = await api.patch(`${base(sPatch)}/itinerary/slots/${criada.data.data.id}`, { weekday: 6, startTime: '09:00', durationMinutes: 60 }, h());
      expect([colide.status, colide.data]).toEqual([409, { success: false, code: 'SLOT_ALREADY_EXISTS' }]);
      expect(await slotsVigentes(sPatch)).toBe(antes);
    });

    it('422 SLOT_HAS_ACTIVE_ALLOCATION quando há titular alocado na faixa; a faixa segue vigente', async () => {
      const res = await api.patch(`${base(sAloc)}/itinerary/slots/${sAloc.slotSegId}`, { weekday: 4, startTime: '10:00', durationMinutes: 60 }, h());
      expect([res.status, res.data]).toEqual([422, { success: false, code: 'SLOT_HAS_ACTIVE_ALLOCATION' }]);
      expect(await slotsVigentes(sAloc)).toBe(1);
    });

    it('400 `Invalid body` e `Invalid params`; 401 sem token', async () => {
      const corpo = await api.patch(`${base(sEnd)}/itinerary/slots/${sEnd.slotSegId}`, { weekday: 9, startTime: '10:00', durationMinutes: 60 }, h());
      expect([corpo.status, corpo.data]).toEqual([400, { success: false, error: 'Invalid body' }]);
      const params = await api.patch(`${base(sEnd)}/itinerary/slots/nao-e-uuid`, { weekday: 3, startTime: '10:00', durationMinutes: 60 }, h());
      expect([params.status, params.data]).toEqual([400, { success: false, error: 'Invalid params' }]);
      const semToken = await api.patch(`${base(sEnd)}/itinerary/slots/${sEnd.slotSegId}`, { weekday: 3, startTime: '10:00', durationMinutes: 60 });
      expect(semToken.status).toBe(401);
    });
  });

  // ── 164 POST .../itinerary/slots/:slotId/end ──────────────────────────────────────────────────────────────────────

  describe('#164 POST .../itinerary/slots/:slotId/end', () => {
    it('200 `{ success, data: { slotId } }` e a vigência fecha em `hoje`; encerrar de novo = 422 SLOT_INACTIVE', async () => {
      const res = await api.post(`${base(sEnd)}/itinerary/slots/${sEnd.slotSegId}/end`, {}, h());

      expect(res.status).toBe(200);
      expect(res.data).toEqual({ success: true, data: { slotId: sEnd.slotSegId } });
      const row = await pool.query(`SELECT upper(valid)::text AS ate, (valid @> $2::date) AS vigente FROM patient_itinerary_slot WHERE id = $1`, [sEnd.slotSegId, hoje]);
      expect(row.rows[0]).toEqual({ ate: hoje, vigente: false });

      const de_novo = await api.post(`${base(sEnd)}/itinerary/slots/${sEnd.slotSegId}/end`, {}, h());
      expect([de_novo.status, de_novo.data]).toEqual([422, { success: false, code: 'SLOT_INACTIVE' }]);
    });

    it('faixa aberta hoje e encerrada hoje some como `valid = empty` (anulada) — LISTA', async () => {
      const criada = await api.post(`${base(sEnd)}/itinerary/slots`, { weekday: 2, startTime: '07:00', durationMinutes: 30 }, h());
      expect(criada.status).toBe(201);
      const fim = await api.post(`${base(sEnd)}/itinerary/slots/${criada.data.data.id}/end`, {}, h());
      expect(fim.status).toBe(200);
      const row = await pool.query(`SELECT isempty(valid) AS anulada FROM patient_itinerary_slot WHERE id = $1`, [criada.data.data.id]);
      expect(row.rows[0].anulada).toBe(true);
    });

    it('404 NOT_FOUND para faixa inexistente; 422 SLOT_HAS_ACTIVE_ALLOCATION com titular; 400 `Invalid params`; 401 sem token', async () => {
      const nenhuma = await api.post(`${base(sEnd)}/itinerary/slots/${UUID_INEXISTENTE}/end`, {}, h());
      expect([nenhuma.status, nenhuma.data]).toEqual([404, { success: false, code: 'NOT_FOUND' }]);

      const comTitular = await api.post(`${base(sAloc)}/itinerary/slots/${sAloc.slotSegId}/end`, {}, h());
      expect([comTitular.status, comTitular.data]).toEqual([422, { success: false, code: 'SLOT_HAS_ACTIVE_ALLOCATION' }]);
      expect(await slotsVigentes(sAloc)).toBe(1);

      const params = await api.post(`${base(sEnd)}/itinerary/slots/nao-e-uuid/end`, {}, h());
      expect([params.status, params.data]).toEqual([400, { success: false, error: 'Invalid params' }]);
      const semToken = await api.post(`${base(sEnd)}/itinerary/slots/${sEnd.slotSegId}/end`, {});
      expect(semToken.status).toBe(401);
    });
  });

  // ── 157 / 156 / 167 — ausência pontual e a aba de substituições ──────────────────────────────────────────────────

  describe('#157 POST .../allocations/:allocationId/absences · #156 PATCH .../absences/:absenceId/substitute · #167 GET .../substitution-requests', () => {
    let segunda1: string;
    let terca: string;
    let semana = 0; // cada `it` abre a ausência no SEU dia (índice único alocação × dia): sem estado herdado de outro `it`
    const proximaSegunda = (): Promise<string> => somaDias(pool, segunda1, 7 * semana++);
    /** Abre uma ausência própria (157) e devolve o que o `it` precisa; falha alto se a abertura não der 201. */
    const abrirAusencia = async (substituteWorkerId?: string): Promise<{ absenceId: string; date: string }> => {
      const date = await proximaSegunda();
      const res = await api.post(url157(), { date, reasonCategory: MOTIVO, ...(substituteWorkerId ? { substituteWorkerId } : {}) }, h());
      expect(res.status).toBe(201);
      return { absenceId: res.data.data.absenceId, date };
    };
    const url157 = (): string => `${base(sAbs)}/itinerary/allocations/${sAbs.segAllocations[0]}/absences`;
    const contagens = async (): Promise<{ pedidos: number; ausencias: number; logs: number }> => {
      const r = await pool.query<{ pedidos: number; ausencias: number; logs: number }>(
        `SELECT (SELECT count(*)::int FROM patient_itinerary_substitution_request WHERE contracted_service_id = $1) AS pedidos,
                (SELECT count(*)::int FROM patient_itinerary_absence ab JOIN patient_itinerary_assignment a ON a.id = ab.assignment_id
                  WHERE a.id = $2) AS ausencias,
                (SELECT count(*)::int FROM patient_itinerary_change_log WHERE contracted_service_id = $1) AS logs`,
        [sAbs.serviceId, sAbs.segAllocations[0]],
      );
      return r.rows[0];
    };

    beforeAll(async () => {
      segunda1 = await proximoDia(pool, hoje, 1);
      terca = await proximoDia(pool, hoje, 2);
    });

    it('157 · 201 sem substituto: `{ absenceId, allocationId, date, substituteWorkerId: null, status: OPEN }`; grava ausência + pedido + registro ABSENCE', async () => {
      const antes = await contagens();
      const date = await proximaSegunda();
      const res = await api.post(url157(), { date, reasonCategory: MOTIVO }, h());

      expect(res.status).toBe(201);
      expect(res.data.success).toBe(true);
      expect(res.data.data).toEqual({
        absenceId: expect.stringMatching(UUID_RE),
        allocationId: sAbs.segAllocations[0],
        date,
        substituteWorkerId: null,
        status: 'OPEN',
      });
      const absenceId1: string = res.data.data.absenceId;
      expect(await contagens()).toEqual({ pedidos: antes.pedidos + 1, ausencias: antes.ausencias + 1, logs: antes.logs + 1 });
      const ab = await pool.query(
        `SELECT to_char(on_date,'YYYY-MM-DD') AS d, substitute_worker_id, substitute_application_id FROM patient_itinerary_absence WHERE id = $1`,
        [absenceId1],
      );
      expect(ab.rows[0]).toEqual({ d: date, substitute_worker_id: null, substitute_application_id: null });
      const log = await pool.query(`SELECT kind, reason_code FROM patient_itinerary_change_log WHERE absence_id = $1`, [absenceId1]);
      expect(log.rows).toEqual([{ kind: 'ABSENCE', reason_code: MOTIVO }]);
    });

    it('157 · 201 com substituto (um Selecionado do serviço): grava `substitute_worker_id` e a candidatura dele', async () => {
      const date = await proximaSegunda();
      const res = await api.post(url157(), { date, reasonCategory: MOTIVO, substituteWorkerId: sAbs.selecionados[0] }, h());

      expect(res.status).toBe(201);
      expect(res.data.data).toMatchObject({ allocationId: sAbs.segAllocations[0], date, substituteWorkerId: sAbs.selecionados[0], status: 'OPEN' });
      const absenceId2: string = res.data.data.absenceId;
      const ab = await pool.query(`SELECT substitute_worker_id, substitute_application_id FROM patient_itinerary_absence WHERE id = $1`, [absenceId2]);
      expect(ab.rows[0].substitute_worker_id).toBe(sAbs.selecionados[0]);
      expect(ab.rows[0].substitute_application_id).toMatch(UUID_RE);
    });

    it('157 · recusas NÃO gravam nada (contagem igual): 409 ABSENCE_ALREADY_EXISTS (mesmo dia), 422 ABSENCE_WEEKDAY_MISMATCH, 422 ABSENCE_DATE_IN_PAST, 422 REASON_REQUIRED, 422 REASON_INVALID', async () => {
      const { date: jaAberto } = await abrirAusencia();
      const antes = await contagens();
      const repetida = await api.post(url157(), { date: jaAberto, reasonCategory: MOTIVO }, h());
      expect([repetida.status, repetida.data]).toEqual([409, { success: false, code: 'ABSENCE_ALREADY_EXISTS' }]);

      const diaErrado = await api.post(url157(), { date: terca, reasonCategory: MOTIVO }, h());
      expect([diaErrado.status, diaErrado.data]).toEqual([422, { success: false, code: 'ABSENCE_WEEKDAY_MISMATCH' }]);

      const passada = await api.post(url157(), { date: await somaDias(pool, hoje, -7), reasonCategory: MOTIVO }, h());
      expect([passada.status, passada.data]).toEqual([422, { success: false, code: 'ABSENCE_DATE_IN_PAST' }]);

      const dataLivre = await proximaSegunda(); // livre de verdade: a recusa tem de ser pelo motivo, não pelo dia ocupado
      const semMotivo = await api.post(url157(), { date: dataLivre }, h());
      expect([semMotivo.status, semMotivo.data]).toEqual([422, { success: false, code: 'REASON_REQUIRED' }]);

      const motivoRuim = await api.post(url157(), { date: dataLivre, reasonCategory: 'CODIGO_QUE_NAO_EXISTE' }, h());
      expect([motivoRuim.status, motivoRuim.data]).toEqual([422, { success: false, code: 'REASON_INVALID' }]);

      expect(await contagens()).toEqual(antes);
    });

    it('157 · 404 NOT_FOUND para alocação inexistente; 400 `Invalid body` (data de calendário inexistente, formato) e `Invalid params`; 401 sem token', async () => {
      const nenhuma = await api.post(`${base(sAbs)}/itinerary/allocations/${UUID_INEXISTENTE}/absences`, { date: segunda1, reasonCategory: MOTIVO }, h());
      expect([nenhuma.status, nenhuma.data]).toEqual([404, { success: false, code: 'NOT_FOUND' }]);

      for (const date of ['2026-02-31', '07/12/2026', '']) {
        const res = await api.post(url157(), { date, reasonCategory: MOTIVO }, h());
        expect([res.status, res.data]).toEqual([400, { success: false, error: 'Invalid body' }]);
      }
      const params = await api.post(`${base(sAbs)}/itinerary/allocations/nao-e-uuid/absences`, { date: segunda1, reasonCategory: MOTIVO }, h());
      expect([params.status, params.data]).toEqual([400, { success: false, error: 'Invalid params' }]);
      const semToken = await api.post(url157(), { date: segunda1, reasonCategory: MOTIVO });
      expect(semToken.status).toBe(401);
    });

    it('156 · 200 põe o substituto (`{ absenceId, allocationId, date, substituteWorkerId, status: OPEN }`) e 200 tira (`null`: o dia volta a ficar sem cobrir)', async () => {
      const { absenceId: absenceId1, date } = await abrirAusencia();
      const poe = await api.patch(`${base(sAbs)}/itinerary/absences/${absenceId1}/substitute`, { substituteWorkerId: sAbs.selecionados[1] }, h());
      expect(poe.status).toBe(200);
      expect(poe.data).toEqual({
        success: true,
        data: { absenceId: absenceId1, allocationId: sAbs.segAllocations[0], date, substituteWorkerId: sAbs.selecionados[1], status: 'OPEN' },
      });
      const depoisDePor = await pool.query(`SELECT substitute_worker_id, substitute_application_id FROM patient_itinerary_absence WHERE id = $1`, [absenceId1]);
      expect(depoisDePor.rows[0].substitute_worker_id).toBe(sAbs.selecionados[1]);
      expect(depoisDePor.rows[0].substitute_application_id).toMatch(UUID_RE);

      const tira = await api.patch(`${base(sAbs)}/itinerary/absences/${absenceId1}/substitute`, { substituteWorkerId: null }, h());
      expect(tira.status).toBe(200);
      expect(tira.data.data).toMatchObject({ absenceId: absenceId1, substituteWorkerId: null, status: 'OPEN' });
      const depoisDeTirar = await pool.query(`SELECT substitute_worker_id, substitute_application_id FROM patient_itinerary_absence WHERE id = $1`, [absenceId1]);
      expect(depoisDeTirar.rows[0]).toEqual({ substitute_worker_id: null, substitute_application_id: null });
    });

    it('156 · 404 NOT_FOUND para ausência inexistente; 400 `Invalid body` (sem a chave, string que não é UUID) e `Invalid params`; 401 sem token', async () => {
      const { absenceId: absenceId1 } = await abrirAusencia();
      const nenhuma = await api.patch(`${base(sAbs)}/itinerary/absences/${UUID_INEXISTENTE}/substitute`, { substituteWorkerId: null }, h());
      expect([nenhuma.status, nenhuma.data]).toEqual([404, { success: false, code: 'NOT_FOUND' }]);

      for (const body of [{}, { substituteWorkerId: 'x' }]) {
        const res = await api.patch(`${base(sAbs)}/itinerary/absences/${absenceId1}/substitute`, body, h());
        expect([res.status, res.data]).toEqual([400, { success: false, error: 'Invalid body' }]);
      }
      const params = await api.patch(`${base(sAbs)}/itinerary/absences/nao-e-uuid/substitute`, { substituteWorkerId: null }, h());
      expect([params.status, params.data]).toEqual([400, { success: false, error: 'Invalid params' }]);
      const semToken = await api.patch(`${base(sAbs)}/itinerary/absences/${absenceId1}/substitute`, { substituteWorkerId: null });
      expect(semToken.status).toBe(401);
    });

    it('167 · 200 lista os pedidos criados pelas ausências (`upcoming` por padrão, mais próximo primeiro); `past` vem vazio', async () => {
      const absenceId1 = (await abrirAusencia()).absenceId;
      const absenceId2 = (await abrirAusencia(sAbs.selecionados[0])).absenceId;
      const res = await api.get(`${base(sAbs)}/substitution-requests`, h());

      expect(res.status).toBe(200);
      expect(res.data.success).toBe(true);
      expect(res.data.data).toMatchObject({ patientId: sAbs.patientId, serviceId: sAbs.serviceId, when: 'upcoming' });
      const pedidosNoBanco = await pool.query<{ request_id: string }>(
        `SELECT request_id FROM patient_itinerary_absence WHERE id = ANY($1::uuid[]) ORDER BY on_date`,
        [[absenceId1, absenceId2]],
      );
      const requests = res.data.data.requests as Array<{ requestId: string; outgoingWorkerId: string; reasonCode: string }>;
      // a lista traz também os pedidos de OUTROS `it`s deste serviço: olha só os DESTE, na mesma ordem do banco (mais próximo primeiro)
      const meus = pedidosNoBanco.rows.map((r) => r.request_id);
      const doTeste = requests.filter((r) => meus.includes(r.requestId));
      expect(doTeste.map((r) => r.requestId)).toEqual(meus);
      for (const r of doTeste) {
        expect(r).toMatchObject({ outgoingWorkerId: sAbs.segWorkers[0], reasonCode: MOTIVO });
      }

      const passado = await api.get(`${base(sAbs)}/substitution-requests?when=past`, h());
      expect(passado.status).toBe(200);
      expect(passado.data.data).toMatchObject({ when: 'past', requests: [] });
    });

    it('167 · serviço sem pedido: 200 com `requests: []`; `when` fora de upcoming|past = 400 `Invalid query`; sid inválido = 400 `Invalid params`; serviço inexistente = 404; 401 sem token', async () => {
      const vazio = await api.get(`${base(sAloc)}/substitution-requests`, h());
      expect(vazio.status).toBe(200);
      expect(vazio.data).toEqual({ success: true, data: { patientId: sAloc.patientId, serviceId: sAloc.serviceId, when: 'upcoming', requests: [] } });

      const query = await api.get(`${base(sAloc)}/substitution-requests?when=todos`, h());
      expect([query.status, query.data]).toEqual([400, { success: false, error: 'Invalid query' }]);
      const params = await api.get(`/api/admin/patients/${sAloc.patientId}/contracted-services/nao-e-uuid/substitution-requests`, h());
      expect([params.status, params.data]).toEqual([400, { success: false, error: 'Invalid params' }]);
      const nenhum = await api.get(`/api/admin/patients/${sAloc.patientId}/contracted-services/${UUID_INEXISTENTE}/substitution-requests`, h());
      expect(nenhum.status).toBe(404);
      const semToken = await api.get(`${base(sAloc)}/substitution-requests`);
      expect(semToken.status).toBe(401);
    });
  });

  // ── 173 / 174 / 175 / 176 / 177 — equipe do serviço ───────────────────────────────────────────────────────────────

  describe('#173 GET .../team · #174 GET .../team/:workerId/contact · #175 POST .../team/:workerId/contact · #176 POST .../team/reject · #177 POST .../team/revert', () => {
    const teamUrl = (): string => `${base(sTeam)}/team`;
    const ids = (lista: Array<{ workerId: string }>): string[] => lista.map((m) => m.workerId).sort();
    const rejeicoesAbertas = async (): Promise<number> =>
      contar(`SELECT count(*)::int AS n FROM contracted_service_rejections WHERE service_id = $1 AND reverted_at IS NULL`, [sTeam.serviceId]);
    /** Rejeita pela API (176) o Selecionado 0: o estado de que 177 precisa nasce no PRÓPRIO `it`, não de um `it` anterior. */
    const rejeitarSelecionado0 = async (): Promise<void> => {
      const res = await api.post(`${teamUrl()}/reject`, { workerId: sTeam.selecionados[0], reasonCategory: 'OTHER' }, h());
      expect(res.status).toBe(200);
    };

    // Cada `it` parte da equipe sem rejeição (o serviço é sintético, do próprio teste; o `DELETE` é só da massa, como o do `seedItinerarioB2`).
    beforeEach(async () => {
      await pool.query(`DELETE FROM contracted_service_rejections WHERE service_id = $1`, [sTeam.serviceId]);
    });

    it('173 · 200 `{ serviceId, vacancyId, asOf, selected, inService, rejected }`: titular em inService com a faixa, os 2 Selecionados em selected, ninguém rejeitado', async () => {
      const res = await api.get(teamUrl(), h());

      expect(res.status).toBe(200);
      expect(res.data.success).toBe(true);
      const t = res.data.data;
      expect(Object.keys(t).sort()).toEqual(['asOf', 'inService', 'rejected', 'selected', 'serviceId', 'vacancyId']);
      expect(t).toMatchObject({ serviceId: sTeam.serviceId, vacancyId: sTeam.vacancyId, asOf: hoje, rejected: [] });
      expect(ids(t.selected)).toEqual([...sTeam.selecionados].sort());
      expect(ids(t.inService)).toEqual([...sTeam.segWorkers].sort());
      expect(t.inService[0].allocations).toEqual([{ allocationId: sTeam.segAllocations[0], weekday: 1, startTime: '08:00', endTime: '12:00' }]);
    });

    it('173 · 400 `Invalid params`; 404 para serviço inexistente; 401 sem token', async () => {
      const params = await api.get(`/api/admin/patients/${sTeam.patientId}/contracted-services/nao-e-uuid/team`, h());
      expect([params.status, params.data]).toEqual([400, { success: false, error: 'Invalid params' }]);
      const nenhum = await api.get(`/api/admin/patients/${sTeam.patientId}/contracted-services/${UUID_INEXISTENTE}/team`, h());
      expect(nenhum.status).toBe(404);
      const semToken = await api.get(teamUrl());
      expect(semToken.status).toBe(401);
    });

    it('174 · 200 `{ workerId, displayName, history: [] }` para quem está na equipe, antes de qualquer contato', async () => {
      const res = await api.get(`${teamUrl()}/${sTeam.selecionados[1]}/contact`, h());

      expect(res.status).toBe(200);
      expect(res.data.success).toBe(true);
      expect(Object.keys(res.data.data).sort()).toEqual(['displayName', 'history', 'workerId']);
      expect(res.data.data).toMatchObject({ workerId: sTeam.selecionados[1], history: [] });
    });

    it('175 · 200 grava UMA linha por POST (append-only), devolve o histórico com o mais recente primeiro', async () => {
      const url = `${teamUrl()}/${sTeam.selecionados[1]}/contact`;
      const nota = 'nota-sintetica-crl1';
      const primeiro = await api.post(url, { contacted: true, eventDate: hoje, note: nota }, h());
      expect(primeiro.status).toBe(200);
      expect(primeiro.data.data.history).toHaveLength(1);
      expect(primeiro.data.data.history[0]).toEqual({
        id: expect.stringMatching(UUID_RE),
        contacted: true,
        eventDate: hoje,
        note: nota,
        createdAt: expect.any(String),
      });

      const segundo = await api.post(url, { contacted: false, eventDate: hoje }, h());
      expect(segundo.status).toBe(200);
      expect(segundo.data.data.history.map((e: { contacted: boolean }) => e.contacted)).toEqual([false, true]);
      expect(segundo.data.data.history[0].note).toBeNull();

      const lido = await api.get(url, h());
      expect(lido.data.data.history).toEqual(segundo.data.data.history);
      expect(await contar(`SELECT count(*)::int AS n FROM service_team_contact_log WHERE service_id = $1 AND worker_id = $2`, [sTeam.serviceId, sTeam.selecionados[1]])).toBe(2);
    });

    it('174/175 · 404 NOT_FOUND para quem NÃO está na equipe (GET e POST), sem gravar; 400 `Invalid body` (data fora de AAAA-MM-DD, contacted não boolean) e `Invalid params`; 401 sem token', async () => {
      const antes = await contar(`SELECT count(*)::int AS n FROM service_team_contact_log WHERE service_id = $1`, [sTeam.serviceId]);
      const get = await api.get(`${teamUrl()}/${UUID_INEXISTENTE}/contact`, h());
      expect([get.status, get.data]).toEqual([404, { success: false, code: 'NOT_FOUND' }]);
      const post = await api.post(`${teamUrl()}/${UUID_INEXISTENTE}/contact`, { contacted: true, eventDate: hoje }, h());
      expect([post.status, post.data]).toEqual([404, { success: false, code: 'NOT_FOUND' }]);

      const url = `${teamUrl()}/${sTeam.selecionados[0]}/contact`;
      for (const body of [{ contacted: true, eventDate: '07/12/2026' }, { contacted: 'sim', eventDate: hoje }, { eventDate: hoje }]) {
        const res = await api.post(url, body, h());
        expect([res.status, res.data]).toEqual([400, { success: false, error: 'Invalid body' }]);
      }
      const params = await api.get(`${teamUrl()}/nao-e-uuid/contact`, h());
      expect([params.status, params.data]).toEqual([400, { success: false, error: 'Invalid params' }]);
      expect((await api.get(url)).status).toBe(401);
      expect((await api.post(url, { contacted: true, eventDate: hoje })).status).toBe(401);
      expect(await contar(`SELECT count(*)::int AS n FROM service_team_contact_log WHERE service_id = $1`, [sTeam.serviceId])).toBe(antes);
    });

    it('176 · 200 rejeita um Selecionado: devolve a equipe recalculada (ele sai de selected e entra em rejected com o motivo) e grava a rejeição aberta', async () => {
      const res = await api.post(`${teamUrl()}/reject`, { workerId: sTeam.selecionados[0], reasonCategory: 'OTHER' }, h());

      expect(res.status).toBe(200);
      const t = res.data.data;
      expect(ids(t.selected)).toEqual([sTeam.selecionados[1]]);
      expect(t.rejected).toHaveLength(1);
      expect(t.rejected[0]).toMatchObject({ workerId: sTeam.selecionados[0], reasonCategory: 'OTHER' });
      expect(ids(t.inService)).toEqual([...sTeam.segWorkers].sort());
      expect(await rejeicoesAbertas()).toBe(1);
      const row = await pool.query(`SELECT worker_id, reject_reason_category FROM contracted_service_rejections WHERE service_id = $1 AND reverted_at IS NULL`, [sTeam.serviceId]);
      expect(row.rows).toEqual([{ worker_id: sTeam.selecionados[0], reject_reason_category: 'OTHER' }]);
    });

    it('176 · recusas sem gravar: 422 SERVICE_TEAM_WORKER_ALLOCATED (titular), 422 SERVICE_TEAM_NOT_SELECTED (fora do serviço), 422 SERVICE_TEAM_REASON_REQUIRED/INVALID, 404 serviço inexistente, 400 `Invalid body`/`Invalid params`, 401 sem token', async () => {
      const antes = await rejeicoesAbertas();
      const titular = await api.post(`${teamUrl()}/reject`, { workerId: sTeam.segWorkers[0], reasonCategory: 'OTHER' }, h());
      expect([titular.status, titular.data]).toEqual([422, { success: false, code: 'SERVICE_TEAM_WORKER_ALLOCATED', error: 'remova do itinerário primeiro' }]);

      const fora = await api.post(`${teamUrl()}/reject`, { workerId: UUID_INEXISTENTE, reasonCategory: 'OTHER' }, h());
      expect([fora.status, fora.data]).toEqual([422, { success: false, code: 'SERVICE_TEAM_NOT_SELECTED' }]);

      const semMotivo = await api.post(`${teamUrl()}/reject`, { workerId: sTeam.selecionados[1] }, h());
      expect([semMotivo.status, semMotivo.data]).toEqual([422, { success: false, code: 'SERVICE_TEAM_REASON_REQUIRED' }]);
      const motivoRuim = await api.post(`${teamUrl()}/reject`, { workerId: sTeam.selecionados[1], reasonCategory: 'CODIGO_QUE_NAO_EXISTE' }, h());
      expect([motivoRuim.status, motivoRuim.data]).toEqual([422, { success: false, code: 'SERVICE_TEAM_REASON_INVALID' }]);

      const nenhum = await api.post(`/api/admin/patients/${sTeam.patientId}/contracted-services/${UUID_INEXISTENTE}/team/reject`, { workerId: sTeam.selecionados[1], reasonCategory: 'OTHER' }, h());
      expect([nenhum.status, nenhum.data]).toEqual([404, { success: false, code: 'NOT_FOUND' }]);

      const corpo = await api.post(`${teamUrl()}/reject`, { workerId: 'x', reasonCategory: 'OTHER' }, h());
      expect([corpo.status, corpo.data]).toEqual([400, { success: false, error: 'Invalid body' }]);
      const params = await api.post(`/api/admin/patients/${sTeam.patientId}/contracted-services/nao-e-uuid/team/reject`, { workerId: sTeam.selecionados[1], reasonCategory: 'OTHER' }, h());
      expect([params.status, params.data]).toEqual([400, { success: false, error: 'Invalid params' }]);
      expect((await api.post(`${teamUrl()}/reject`, { workerId: sTeam.selecionados[1], reasonCategory: 'OTHER' })).status).toBe(401);
      expect(await rejeicoesAbertas()).toBe(antes);
    });

    it('177 · recusas sem gravar: 422 SERVICE_TEAM_NOT_REJECTED (quem nunca foi rejeitado — LISTA: 422, não 404), 422 SERVICE_TEAM_REASON_INVALID (motivo de rejeitar não serve para reverter), 422 SERVICE_TEAM_REASON_REQUIRED, 400, 401', async () => {
      await rejeitarSelecionado0();
      const antes = await rejeicoesAbertas();
      const nuncaRejeitado = await api.post(`${teamUrl()}/revert`, { workerId: sTeam.selecionados[1], reasonCategory: 'REAVALIACAO' }, h());
      expect([nuncaRejeitado.status, nuncaRejeitado.data]).toEqual([422, { success: false, code: 'SERVICE_TEAM_NOT_REJECTED' }]);

      const motivoDeRejeitar = await api.post(`${teamUrl()}/revert`, { workerId: sTeam.selecionados[0], reasonCategory: MOTIVO }, h());
      expect([motivoDeRejeitar.status, motivoDeRejeitar.data]).toEqual([422, { success: false, code: 'SERVICE_TEAM_REASON_INVALID' }]);

      const semMotivo = await api.post(`${teamUrl()}/revert`, { workerId: sTeam.selecionados[0] }, h());
      expect([semMotivo.status, semMotivo.data]).toEqual([422, { success: false, code: 'SERVICE_TEAM_REASON_REQUIRED' }]);

      const corpo = await api.post(`${teamUrl()}/revert`, { reasonCategory: 'REAVALIACAO' }, h());
      expect([corpo.status, corpo.data]).toEqual([400, { success: false, error: 'Invalid body' }]);
      expect((await api.post(`${teamUrl()}/revert`, { workerId: sTeam.selecionados[0], reasonCategory: 'REAVALIACAO' })).status).toBe(401);
      expect(await rejeicoesAbertas()).toBe(antes);
    });

    it('177 · 200 desfaz a rejeição (REAVALIACAO): volta para selected, rejected vazio, a linha fica com `reverted_at` (histórico preservado); reverter de novo = 422', async () => {
      await rejeitarSelecionado0();
      const res = await api.post(`${teamUrl()}/revert`, { workerId: sTeam.selecionados[0], reasonCategory: 'REAVALIACAO' }, h());

      expect(res.status).toBe(200);
      expect(res.data.data.rejected).toEqual([]);
      expect(ids(res.data.data.selected)).toEqual([...sTeam.selecionados].sort());
      expect(await rejeicoesAbertas()).toBe(0);
      const historico = await pool.query(`SELECT worker_id, reverted_at IS NOT NULL AS revertida FROM contracted_service_rejections WHERE service_id = $1`, [sTeam.serviceId]);
      expect(historico.rows).toEqual([{ worker_id: sTeam.selecionados[0], revertida: true }]);

      const denovo = await api.post(`${teamUrl()}/revert`, { workerId: sTeam.selecionados[0], reasonCategory: 'REAVALIACAO' }, h());
      expect([denovo.status, denovo.data]).toEqual([422, { success: false, code: 'SERVICE_TEAM_NOT_REJECTED' }]);
    });
  });
});
