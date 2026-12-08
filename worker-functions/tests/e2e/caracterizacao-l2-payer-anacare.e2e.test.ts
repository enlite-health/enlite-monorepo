/**
 * Caracterização L2 (payer-service) — grupo ANA CARE HORAS (2 rotas; T280 nº 32 e 401; card #72, T283).
 *
 *   32  POST /api/admin/anacare-hours/shifts/validate-batch
 *   401 POST /api/internal/anacare-hours/sync
 *
 * Congela o que as rotas FAZEM HOJE no monólito, para o payer-service passar no mesmo teste: status, forma do corpo, efeito no banco.
 * HTTP real (listener numa porta efêmera, cadeia de verdade do `src/index.ts`: correlação → dbSession → auth mock → AuthMiddleware →
 * PermissionMiddleware com o engine LIGADO → rotas reais → controller real → service real), Postgres real, nenhum mock de dado.
 *
 * Por que em processo e não no contêiner da API: o contêiner do CI sobe SEM `ANACARE_HOURS_SOURCE` (as 2 rotas respondem 503 fail-closed
 * lá), e a fonte falsa só liga por env ANTES do primeiro import de `src/` — mesmo desenho de `anacare-hours-api.e2e.test.ts`.
 *
 * Efeito para fora (stub): Ana Care (horas/turnos) → `ANACARE_HOURS_SOURCE=fake` (`FakeAnaCareShiftsSource` + `FakeAnaCareSyncDependencies`,
 * [ANACARE_HOURS] do catálogo de stub). Prova de 0 chamada real: (1) o setup do jest bloqueia terceiro (`scripts/rede-bloqueada-em-teste.cjs`),
 * e (2) o último `describe` espia `net.Socket.connect` durante as duas rotas e exige que NENHUM destino seja fora de loopback.
 *
 * Massa sintética: turnos `FAKE-2026-09-*` da fonte falsa, usuários `crl2-an-*@e2e.local`; nenhum nome, documento ou texto clínico.
 *
 * LISTA (comportamento gravado como está, sem conserto):
 *   - validate-batch responde 200 mesmo quando NENHUM item deu certo: o erro é por item (`ok:false` + `code`), nunca no status.
 *   - o teto do lote existe duas vezes: o zod (`.max(200)`) corta com 400 ANTES do service, então o `throw` do service
 *     (`lote acima do limite` com código `TURNO_NAO_ENCONTRADO`) é código morto pela borda.
 *   - sync em modo `fake`: a corrida roda com repositórios EM MEMÓRIA — não escreve `anacare_patient_month` nem `anacare_sync_run`.
 *     O efeito no banco do sync de produção (modo `real`) está provado em `anacare-hours-ultimo-dia-do-mes.e2e.test.ts`, não aqui.
 *   - sync interno sem `X-Internal-Secret` e sem OIDC responde 403 `{ error: 'Forbidden' }` (não 401).
 */
import net from 'net';
import { Pool } from 'pg';
import {
  montarAppDeFamilia, tokenMock, grupoComCelulas, limparIamFixtures, garantirCelula, TENANT_E2E, type AppDeFamilia,
} from './helpers/permissionFamilyHarness';

const DATABASE_URL = process.env.DATABASE_URL || 'postgresql://enlite_admin:enlite_password@localhost:5432/enlite_e2e';
const INTERNAL_SECRET = 'crl2-secret-so-deste-teste';

describe('L2 · payer · Ana Care horas — 2 rotas (caracterização pela borda, fonte falsa)', () => {
  let pool: Pool;
  let app: AppDeFamilia;

  const U = { leitura: 'crl2-an-leitura', completo: 'crl2-an-completo', semGrupo: 'crl2-an-sem-grupo' };
  const GRUPOS = { leitura: 'CRL2 AN Leitura', completo: 'CRL2 AN Completo' };
  const envAnterior: Record<string, string | undefined> = {};
  const setEnv = (k: string, v: string): void => {
    if (!(k in envAnterior)) envAnterior[k] = process.env[k];
    process.env[k] = v;
  };
  const unsetEnv = (k: string): void => {
    if (!(k in envAnterior)) envAnterior[k] = process.env[k];
    delete process.env[k];
  };

  async function chamar(
    metodo: string, caminho: string, headers: Record<string, string>, body?: unknown,
  ): Promise<{ status: number; body: any }> {
    const res = await fetch(`${app.url}${caminho}`, {
      method: metodo,
      headers: { 'Content-Type': 'application/json', ...headers },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    return { status: res.status, body: await res.json().catch(() => ({})) };
  }
  const admin = (uid: string): Record<string, string> => ({ Authorization: tokenMock(uid) });
  const interno = { 'X-Internal-Secret': INTERNAL_SECRET };
  const validacoes = async (ids: string[]) =>
    (await pool.query(
      `SELECT source_shift_id, status, validated_by, approved_hours::float8 AS approved_hours, reason, note_encrypted
         FROM shift_hours_validation WHERE source = 'anacare' AND source_shift_id = ANY($1::text[]) ORDER BY source_shift_id`,
      [ids],
    )).rows;

  async function limpar(): Promise<void> {
    // `shift_hours_validation.validated_by` é FK para `users` (migration 437): apaga ANTES dos usuários.
    await pool.query(`DELETE FROM shift_hours_validation WHERE source = 'anacare' AND source_shift_id LIKE 'FAKE-%'`);
    await limparIamFixtures(pool, { uids: Object.values(U), grupos: Object.values(GRUPOS) });
  }

  beforeAll(async () => {
    pool = new Pool({ connectionString: DATABASE_URL });
    await limpar();
    await pool.query(
      `INSERT INTO users (firebase_uid, email, display_name, role, status, is_active, tenant_id) VALUES
         ($1, 'crl2-an-leitura@e2e.local', 'Leitora Sintetica QA', 'admin', 'ACTIVE', true, $3),
         ($2, 'crl2-an-completo@e2e.local', 'Validador Sintetico QA', 'admin', 'ACTIVE', true, $3)`,
      [U.leitura, U.completo, TENANT_E2E],
    );
    for (const [resource, action] of [['anacare_hours', 'read'], ['anacare_hours', 'validate']] as const) {
      await garantirCelula(pool, { resource, action, category: 'Pacientes' });
    }
    await grupoComCelulas(pool, { nome: GRUPOS.leitura, uid: U.leitura, celulas: [['anacare_hours', 'read']] });
    await grupoComCelulas(pool, { nome: GRUPOS.completo, uid: U.completo, celulas: [['anacare_hours', 'read'], ['anacare_hours', 'validate']] });

    setEnv('USE_MOCK_AUTH', 'true');
    setEnv('PERMISSION_ENGINE_ENABLED', 'true');
    setEnv('PERMISSION_ENFORCED_ROUTES', 'admin.patients');
    setEnv('PERMISSION_CACHE_TTL_MS', '0');
    setEnv('DATABASE_URL', DATABASE_URL);
    setEnv('INTERNAL_TOKEN_SECRET', INTERNAL_SECRET);

    const anacareHours = await import('@modules/anacare-hours');
    const { internalAuthMiddleware } = await import('@modules/notification');
    const { systemContextMiddleware } = await import('@shared/database/systemContextMiddleware');
    app = await montarAppDeFamilia({
      enforcedRoutes: 'admin.patients',
      montarRotas: ({ app: express, auth, permissions }) => {
        express.use('/api/admin', anacareHours.createAnaCareHoursRoutes(new anacareHours.AnaCareHoursController(), auth, permissions));
        // Mesma ordem do `src/index.ts`: contexto de sistema → guard interno → rota. UMA instância do controller (guard de dedup).
        express.use(
          '/api/internal',
          systemContextMiddleware('job:internal'),
          internalAuthMiddleware,
          anacareHours.createAnaCareHoursSyncInternalRoutes(new anacareHours.AnaCareHoursSyncController()),
        );
      },
    });
  }, 30000);

  afterAll(async () => {
    await app?.fechar();
    const { DatabaseConnection } = await import('@shared/database/DatabaseConnection');
    await DatabaseConnection.getInstance().close();
    await limpar();
    await pool.end();
    for (const [k, v] of Object.entries(envAnterior)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  // ── 32 POST /api/admin/anacare-hours/shifts/validate-batch ─────────────────────────────────────────────────────────

  describe('#32 POST /api/admin/anacare-hours/shifts/validate-batch', () => {
    const URL_LOTE = '/api/admin/anacare-hours/shifts/validate-batch';

    it('503 `ANACARE_SOURCE_NOT_CONFIGURED` sem a env da fonte (fail-closed), mesmo autenticado e com célula; nada gravado', async () => {
      unsetEnv('ANACARE_HOURS_SOURCE');
      const res = await chamar('POST', URL_LOTE, admin(U.completo), { shiftIds: ['FAKE-2026-09-4-0-0'] });
      expect(res.status).toBe(503);
      expect(res.body).toEqual({ success: false, error: 'Ana Care source not configured', code: 'ANACARE_SOURCE_NOT_CONFIGURED' });
      expect(await validacoes(['FAKE-2026-09-4-0-0'])).toEqual([]);
    });

    describe('com ANACARE_HOURS_SOURCE=fake', () => {
      beforeAll(() => setEnv('ANACARE_HOURS_SOURCE', 'fake'));

      it('200 `{ success, data: { results } }`: um resultado por turno, na ordem pedida, e cada validado grava `shift_hours_validation`', async () => {
        const ids = ['FAKE-2026-09-3-0-0', 'FAKE-2026-09-3-0-1', 'FAKE-2026-09-3-0-2'];
        const res = await chamar('POST', URL_LOTE, admin(U.completo), { shiftIds: ids });
        expect(res.status).toBe(200);
        expect(res.body).toEqual({ success: true, data: { results: ids.map((shiftId) => ({ shiftId, ok: true })) } });

        const rows = await validacoes(ids);
        expect(rows).toHaveLength(3);
        for (const r of rows) {
          expect(r).toMatchObject({ status: 'validado', validated_by: U.completo, reason: null, note_encrypted: null });
          expect(typeof r.approved_hours).toBe('number');
        }
      });

      it('lote misto: o erro é POR ITEM — turno já validado → `JA_VALIDADO`, turno que a fonte não tem → `TURNO_NAO_ENCONTRADO`; os bons gravam', async () => {
        const novo = 'FAKE-2026-09-5-0-0';
        const res = await chamar('POST', URL_LOTE, admin(U.completo), {
          shiftIds: ['FAKE-2026-09-3-0-0', 'FAKE-nao-existe-crl2', novo],
        });
        expect(res.status).toBe(200);
        expect(res.body.data.results).toEqual([
          { shiftId: 'FAKE-2026-09-3-0-0', ok: false, code: 'JA_VALIDADO' },
          { shiftId: 'FAKE-nao-existe-crl2', ok: false, code: 'TURNO_NAO_ENCONTRADO' },
          { shiftId: novo, ok: true },
        ]);
        expect((await validacoes([novo]))[0]).toMatchObject({ status: 'validado', validated_by: U.completo });
        expect(await validacoes(['FAKE-nao-existe-crl2'])).toEqual([]);
      });

      it('mesmo id repetido no lote: o 1º valida, o 2º já o encontra validado (`JA_VALIDADO`) — uma linha só no banco', async () => {
        const id = 'FAKE-2026-09-6-0-0';
        const res = await chamar('POST', URL_LOTE, admin(U.completo), { shiftIds: [id, id] });
        expect(res.status).toBe(200);
        expect(res.body.data.results).toEqual([{ shiftId: id, ok: true }, { shiftId: id, ok: false, code: 'JA_VALIDADO' }]);
        expect(await validacoes([id])).toHaveLength(1);
      });

      it('LISTA: 200 mesmo quando NENHUM item deu certo — o status não sinaliza falha total', async () => {
        const res = await chamar('POST', URL_LOTE, admin(U.completo), { shiftIds: ['FAKE-nao-existe-crl2-a', 'FAKE-2026-09-3-0-0'] });
        expect(res.status).toBe(200);
        expect(res.body.success).toBe(true);
        expect(res.body.data.results.every((r: { ok: boolean }) => r.ok === false)).toBe(true);
      });

      it('400 `Invalid body` sem escrita: sem `shiftIds`, vazio, não-array, id vazio, id que não é string e lote de 201', async () => {
        const maus: unknown[] = [
          {}, { shiftIds: [] }, { shiftIds: 'FAKE-2026-09-7-0-0' }, { shiftIds: [''] }, { shiftIds: [123] },
          { shiftIds: Array.from({ length: 201 }, (_, i) => `FAKE-2026-09-7-${i}-0`) },
        ];
        for (const body of maus) {
          const res = await chamar('POST', URL_LOTE, admin(U.completo), body);
          expect(res.status).toBe(400);
          expect(res.body).toEqual({ success: false, error: 'Invalid body' });
        }
        expect(await validacoes(['FAKE-2026-09-7-0-0'])).toEqual([]);
      });

      it('lote de exatamente 200 passa pelo zod (200 e 200 resultados); LISTA: o teto de 200 do service é código morto pela borda', async () => {
        const ids = Array.from({ length: 200 }, (_, i) => `FAKE-nao-existe-crl2-lote-${i}`);
        const res = await chamar('POST', URL_LOTE, admin(U.completo), { shiftIds: ids });
        expect(res.status).toBe(200);
        expect(res.body.data.results).toHaveLength(200);
        expect(res.body.data.results[0]).toEqual({ shiftId: ids[0], ok: false, code: 'TURNO_NAO_ENCONTRADO' });
      });

      it('403 só com `anacare_hours:read` (sem `:validate`) e 403 sem célula nenhuma; o banco não muda', async () => {
        const id = 'FAKE-2026-09-8-0-0';
        const leitura = await chamar('POST', URL_LOTE, admin(U.leitura), { shiftIds: [id] });
        expect(leitura.status).toBe(403);
        const semGrupo = await chamar('POST', URL_LOTE, admin(U.semGrupo), { shiftIds: [id] });
        expect(semGrupo.status).toBe(403);
        expect(await validacoes([id])).toEqual([]);
      });

      it('401 sem token', async () => {
        const res = await chamar('POST', URL_LOTE, {}, { shiftIds: ['FAKE-2026-09-8-0-0'] });
        expect(res.status).toBe(401);
      });
    });
  });

  // ── 401 POST /api/internal/anacare-hours/sync ──────────────────────────────────────────────────────────────────────

  describe('#401 POST /api/internal/anacare-hours/sync', () => {
    const URL_SYNC = '/api/internal/anacare-hours/sync';

    it('403 `{ error: Forbidden }` sem `X-Internal-Secret` e com segredo errado (LISTA: 403, não 401)', async () => {
      setEnv('ANACARE_HOURS_SOURCE', 'fake');
      const sem = await chamar('POST', URL_SYNC, {}, { month: '2026-09' });
      expect(sem.status).toBe(403);
      expect(sem.body).toEqual({ error: 'Forbidden' });
      const errado = await chamar('POST', URL_SYNC, { 'X-Internal-Secret': 'segredo-errado' }, { month: '2026-09' });
      expect(errado.status).toBe(403);
      expect(errado.body).toEqual({ error: 'Forbidden' });
    });

    it('400 `Invalid body`: mês fora da forma, cursor negativo/não inteiro, budgetMs zero', async () => {
      for (const body of [{ month: '2026-13' }, { month: '2026-9' }, { cursor: -1 }, { cursor: 1.5 }, { budgetMs: 0 }]) {
        const res = await chamar('POST', URL_SYNC, interno, body);
        expect(res.status).toBe(400);
        expect(res.body).toEqual({ success: false, error: 'Invalid body' });
      }
    });

    it('LISTA: 500 `Internal error` genérico na 1ª corrida sem `ANACARE_DIRECTORY_MIN_ABSOLUTE` (fail-closed do runner) — erro de configuração vira 500, sem código', async () => {
      unsetEnv('ANACARE_DIRECTORY_MIN_ABSOLUTE');
      const res = await chamar('POST', URL_SYNC, interno, { month: '2026-09' });
      expect(res.status).toBe(500);
      expect(res.body).toEqual({ success: false, error: 'Internal error' });
    });

    it('200 com a fonte falsa: corpo com as 11 chaves do resultado da corrida, sem cursor (corrida inteira) e sem dedup', async () => {
      setEnv('ANACARE_DIRECTORY_MIN_ABSOLUTE', '0'); // piso da 1ª corrida: o mesmo valor de `docker-compose.anacare-hours-min-absolute.yml`
      const res = await chamar('POST', URL_SYNC, interno, { month: '2026-09' });
      expect(res.status).toBe(200);
      expect(Object.keys(res.body).sort()).toEqual([
        'deduped', 'nextCursor', 'reservationsDone', 'reservationsProcessed', 'reservationsTotal', 'runStartedAt',
        'shiftsRead', 'shiftsSkippedNoPatient', 'shiftsSkippedNoProvider', 'shiftsWritten', 'success',
      ]);
      expect(res.body).toMatchObject({ success: true, deduped: false, nextCursor: null });
      for (const k of ['shiftsRead', 'reservationsProcessed', 'shiftsWritten', 'reservationsTotal', 'reservationsDone', 'shiftsSkippedNoPatient', 'shiftsSkippedNoProvider']) {
        expect(typeof res.body[k]).toBe('number');
      }
      // Valores que a fonte falsa fixa HOJE (1 reserva no diretório falso): quem trocar a fonte/contagem quebra aqui de propósito.
      expect({
        reservationsTotal: res.body.reservationsTotal,
        reservationsDone: res.body.reservationsDone,
        reservationsProcessed: res.body.reservationsProcessed,
        shiftsRead: res.body.shiftsRead,
        shiftsWritten: res.body.shiftsWritten,
        shiftsSkippedNoPatient: res.body.shiftsSkippedNoPatient,
        shiftsSkippedNoProvider: res.body.shiftsSkippedNoProvider,
      }).toEqual(VALORES_FONTE_FALSA);
      expect(Number.isNaN(Date.parse(res.body.runStartedAt))).toBe(false);
    });

    it('200 sem corpo: o mês cai no mês corrente (corpo opcional)', async () => {
      const res = await fetch(`${app.url}${URL_SYNC}`, { method: 'POST', headers: interno });
      expect(res.status).toBe(200);
      expect(((await res.json()) as { success: boolean }).success).toBe(true);
    });

    it('503 `ANACARE_SOURCE_NOT_CONFIGURED` sem a env da fonte, com segredo válido', async () => {
      // O runner é montado uma vez e fica em cache na instância do controller; um controller NOVO relê a env.
      const anacareHours = await import('@modules/anacare-hours');
      const express = (await import('express')).default;
      anacareHours.AnaCareHoursSyncController.resetSharedRunnerForTests();
      unsetEnv('ANACARE_HOURS_SOURCE');
      const isolado = express();
      isolado.use(express.json());
      isolado.use('/api/internal', anacareHours.createAnaCareHoursSyncInternalRoutes(new anacareHours.AnaCareHoursSyncController()));
      const srv = isolado.listen(0);
      await new Promise<void>((r) => srv.once('listening', () => r()));
      try {
        const port = (srv.address() as net.AddressInfo).port;
        const res = await fetch(`http://127.0.0.1:${port}${URL_SYNC}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
        expect(res.status).toBe(503);
        expect(await res.json()).toEqual({ success: false, error: 'Ana Care source not configured', code: 'ANACARE_SOURCE_NOT_CONFIGURED' });
      } finally {
        await new Promise<void>((r) => srv.close(() => r()));
        setEnv('ANACARE_HOURS_SOURCE', 'fake');
        anacareHours.AnaCareHoursSyncController.resetSharedRunnerForTests();
      }
    });
  });

  // ── 0 chamada real ──────────────────────────────────────────────────────────────────────────────────────────────────

  describe('0 chamada ao Ana Care real', () => {
    it('as duas rotas rodam com a fonte falsa e nenhum socket sai para fora de loopback', async () => {
      setEnv('ANACARE_HOURS_SOURCE', 'fake');
      const { createAnaCareSyncDependencies } = await import('@modules/anacare-hours/infrastructure/AnaCareSyncDependenciesFactory');
      const { FakeAnaCareShiftsSource } = await import('@modules/anacare-hours/infrastructure/FakeAnaCareShiftsSource');
      expect(createAnaCareSyncDependencies()?.source).toBeInstanceOf(FakeAnaCareShiftsSource);

      const destinos: string[] = [];
      const original = net.Socket.prototype.connect;
      const espia = jest.spyOn(net.Socket.prototype, 'connect').mockImplementation(function (this: net.Socket, ...args: unknown[]) {
        const primeiro = Array.isArray(args[0]) ? args[0][0] : args[0];
        const alvo = primeiro as { host?: string; path?: string } | number | string;
        destinos.push(typeof alvo === 'object' && alvo !== null ? (alvo.host ?? alvo.path ?? 'localhost') : String(args[1] ?? 'localhost'));
        return (original as (...a: unknown[]) => net.Socket).apply(this, args);
      } as never);
      try {
        const lote = await chamar('POST', '/api/admin/anacare-hours/shifts/validate-batch', admin(U.completo), { shiftIds: ['FAKE-2026-09-9-0-0'] });
        const sync = await chamar('POST', '/api/internal/anacare-hours/sync', interno, { month: '2026-09' });
        expect([lote.status, sync.status]).toEqual([200, 200]);
        // Controle do controle: um connect loopback de propósito TEM de aparecer no espião — senão "zero fora de loopback" seria cegueira.
        const sock = net.connect({ host: '127.0.0.1', port: Number(new URL(app.url).port) });
        await new Promise<void>((r) => sock.once('connect', () => r()));
        sock.destroy();
      } finally {
        espia.mockRestore();
      }
      expect(destinos.length).toBeGreaterThan(0); // o espião enxerga o tráfego (banco/loopback): zero não seria prova
      expect(destinos.filter((d) => !/^(127\.0\.0\.1|localhost|::1|::ffff:127\.0\.0\.1)$/.test(d) && !d.startsWith('/'))).toEqual([]);
    });
  });
});

/** O que a fonte falsa devolve HOJE (medido; mesma massa de `anacare-hours-api.e2e.test.ts`: 10 pacientes, 100 turnos). */
const VALORES_FONTE_FALSA = {
  reservationsTotal: 1,
  reservationsDone: 1,
  reservationsProcessed: 1,
  shiftsRead: 100, // 10 pacientes sintéticos x 10 turnos
  shiftsWritten: 10, // 1 linha agregada por paciente
  shiftsSkippedNoPatient: 0,
  shiftsSkippedNoProvider: 0,
};
