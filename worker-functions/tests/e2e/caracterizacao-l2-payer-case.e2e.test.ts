/**
 * Caracterização L2 (payer-service) — grupo OBRAS SOCIAIS e VÍNCULO DO SERVIÇO (3 rotas; T280 nº 73, 153, 154; card #72, T283).
 *
 *   73  GET  /api/admin/insurance-providers
 *   153 POST /api/admin/patients/:id/contracted-services/:sid/contract-link/end
 *   154 POST /api/admin/patients/:id/contracted-services/:sid/contract-link/supersede
 *
 * Congela o que as rotas FAZEM HOJE no monólito, para o payer-service passar no mesmo teste: status, forma do corpo, efeito no banco.
 * HTTP real contra a API da stack de teste (token mock de staff, país AR), Postgres real, nenhum mock de dado. Fixtures e limpeza das suítes
 * 058a (`QA058_` / `T058A-`), que rodam em série (maxWorkers: 1). Os caminhos felizes de end/supersede também aparecem em
 * `058a-vinculo.e2e.test.ts`; aqui entra o que ele não congela: corpo completo, trilha (`superseded_by`/`recorded_by`), todos os 4xx e os 403/401.
 *
 * Efeito para fora (stub): Cloud KMS (cripto de campo) → passthrough da stack de teste (`NODE_ENV=test`: base64, nunca o KMS real). O KMS só
 * entra na resposta por `providers[].workerName` (alocação antiga lida em `ContractedServiceProviderRepository`), então a 1ª prova de end e de
 * supersede semeia um prestador sintético com nome em base64 e exige o nome decifrado no corpo — a cripto passou pelo caminho de teste.
 *
 * LISTA (comportamento gravado como está, sem conserto):
 *   - `end` com `validTo` NO PASSADO ou no futuro é aceito se couber no intervalo vivo: não há trava de "hoje"; só `validTo > início` e `< fim`.
 *   - `end` e `supersede` valem a célula `patient_services:update` SEM `untilEnforced: admin`: com o engine ABAC desligado (stack de teste e CI)
 *     a recrutadora recebe 200 e o vínculo muda. Com o engine ligado em prd a célula decide; o serviço novo precisa reproduzir a mesma regra.
 *   - depois de `end` com `validTo` já passado, o `payer` projetado vira `state: NO_CONTRACT` (não há pagador vigente hoje).
 *   - `supersede` SWITCHED com `validFrom` DENTRO do trecho vivo recorta o vivo em dois (reinsere `[início, validFrom)`); `CORRECTION` troca o
 *     contrato inteiro sem reinserir o trecho anterior.
 */
import { Pool } from 'pg';
import { randomUUID } from 'crypto';
import { criarContrato, criarPagador, criarPaciente, criarServico, limpar, novoPool, vigencia, vincular } from './helpers/contrato058aDb';
import { api, atores, BASE } from './helpers/contrato058aApi';
import type { StaffAuth } from './helpers/staffAuth';

const UUID_INEXISTENTE = '00000000-0000-4000-8000-00000000dead';

describe('L2 · payer · obras sociais e vínculo do serviço — 3 rotas (caracterização pela borda)', () => {
  let pool: Pool;
  let admin: StaffAuth;
  let recrutadora: StaffAuth;
  let workerId = '';

  beforeAll(async () => {
    pool = novoPool();
    await limpar(pool);
    ({ admin, recrutadora } = await atores());
    const w = await pool.query<{ id: string }>(
      `INSERT INTO workers (auth_uid, email, country, timezone, first_name_encrypted, last_name_encrypted)
       VALUES ($1, $2, 'AR', 'America/Argentina/Buenos_Aires', $3, $4) RETURNING id`,
      [`crl2-worker-${randomUUID()}`, `crl2-worker-${randomUUID()}@e2e.local`,
        Buffer.from('Prestador', 'utf8').toString('base64'), Buffer.from('Sintetico', 'utf8').toString('base64')],
    );
    workerId = w.rows[0].id;
  });
  afterAll(async () => {
    await limpar(pool);
    await pool.query(`DELETE FROM contracted_service_providers WHERE worker_id = $1`, [workerId]);
    await pool.query(`DELETE FROM workers WHERE id = $1`, [workerId]);
    await pool.end();
  });

  // ── 73 GET /api/admin/insurance-providers ──────────────────────────────────────────────────────────────────────────

  describe('#73 GET /api/admin/insurance-providers', () => {
    let ativo = ''; let inativo = ''; let teste = '';
    beforeAll(async () => {
      ativo = await criarPagador(pool, 'PREPAGA');
      inativo = await criarPagador(pool, 'OBRA_SOCIAL');
      teste = await criarPagador(pool, 'PRIVATE');
      await pool.query(`UPDATE insurance_providers SET active = false WHERE code = $1`, [inativo]);
      await pool.query(`UPDATE insurance_providers SET is_test = true WHERE code = $1`, [teste]);
    });

    it('200 `{ success, data: { items } }`: cada item só tem `code`, `name`, `payerKind`, `active`; só ATIVOS e sem pagador de teste por default', async () => {
      const res = await api.get(`${BASE}/insurance-providers`, admin);
      expect(res.status).toBe(200);
      expect(res.data.success).toBe(true);
      const items = res.data.data.items as Array<Record<string, unknown>>;
      expect(Object.keys(res.data.data)).toEqual(['items']);
      for (const i of items) expect(Object.keys(i).sort()).toEqual(['active', 'code', 'name', 'payerKind']);
      expect(items.find((i) => i.code === ativo)).toEqual({ code: ativo, name: `QA058 ${ativo}`, payerKind: 'PREPAGA', active: true });
      expect(items.map((i) => i.code)).not.toContain(inativo);
      expect(items.map((i) => i.code)).not.toContain(teste);
      expect(items.every((i) => i.active === true)).toBe(true);
    });

    it('ordem estável: a do banco (`lower(name)`, depois `code`) — não a ordem de bytes do JS (o apóstrofo não conta)', async () => {
      const res = await api.get(`${BASE}/insurance-providers?includeInactive=true`, admin);
      const esperado = (await pool.query<{ code: string }>(
        `SELECT code FROM insurance_providers WHERE COALESCE(is_test, false) = false ORDER BY lower(name), code`)).rows.map((r) => r.code);
      expect((res.data.data.items as Array<{ code: string }>).map((i) => i.code)).toEqual(esperado);
      expect(esperado.length).toBeGreaterThan(2);
    });

    it('`includeInactive=true` traz o inativo (com `active:false`); o pagador de teste continua fora', async () => {
      const res = await api.get(`${BASE}/insurance-providers?includeInactive=true`, admin);
      expect(res.status).toBe(200);
      const items = res.data.data.items as Array<{ code: string; active: boolean }>;
      expect(items.find((i) => i.code === inativo)).toMatchObject({ code: inativo, active: false });
      expect(items.map((i) => i.code)).not.toContain(teste);
    });

    it('`search` filtra por trecho do NOME (sem diferenciar caixa); `%` e `_` são literais; sem achado → `items: []`', async () => {
      const certo = await api.get(`${BASE}/insurance-providers?search=${encodeURIComponent(ativo.toLowerCase())}`, admin);
      expect((certo.data.data.items as Array<{ code: string }>).map((i) => i.code)).toEqual([ativo]);
      const curinga = await api.get(`${BASE}/insurance-providers?search=${encodeURIComponent('%')}`, admin);
      expect(curinga.status).toBe(200);
      expect(curinga.data.data.items).toEqual([]);
      const nada = await api.get(`${BASE}/insurance-providers?search=${encodeURIComponent('zzz-crl2-nao-existe')}`, admin);
      expect(nada.data).toEqual({ success: true, data: { items: [] } });
    });

    it('400 `Invalid query`: `includeInactive` fora de true/false e `search` com mais de 200 caracteres', async () => {
      for (const q of ['includeInactive=sim', `search=${'a'.repeat(201)}`]) {
        const res = await api.get(`${BASE}/insurance-providers?${q}`, admin);
        expect(res.status).toBe(400);
        expect(res.data).toEqual({ success: false, error: 'Invalid query' });
      }
    });

    it('403 para staff que não é admin (célula `catalog_insurance_providers:read` sob `untilEnforced: admin`) e 401 sem token', async () => {
      const rec = await api.get(`${BASE}/insurance-providers`, recrutadora);
      expect(rec.status).toBe(403);
      expect(rec.data).toMatchObject({ success: false, error: 'Admin access required' });
      const sem = await api.get(`${BASE}/insurance-providers`);
      expect(sem.status).toBe(401);
    });
  });

  // ── 153/154 vínculo do serviço com o contrato ─────────────────────────────────────────────────────────────────────

  describe('vínculo serviço → contrato (end e supersede)', () => {
    let provA = ''; let cA1 = ''; let cA2 = ''; let cBR = ''; let provB = ''; let cB1 = '';
    let patient = ''; let s1 = ''; let sOutro = ''; let semVinculo = '';

    const url = (rota: 'end' | 'supersede', serviceId = s1, patientId = patient): string =>
      `${BASE}/patients/${patientId}/contracted-services/${serviceId}/contract-link/${rota}`;
    const vivosDe = async (service: string): Promise<Array<{ contract: string; valid: string; recorded_by: string }>> =>
      (await pool.query(
        `SELECT contract_id AS contract, valid::text AS valid, recorded_by FROM contracted_service_contract
          WHERE contracted_service_id = $1 AND superseded_at IS NULL ORDER BY valid`, [service])).rows;
    const marcadas = async (service: string): Promise<Array<{ superseded_reason: string; superseded_by: string }>> =>
      (await pool.query(
        `SELECT superseded_reason, superseded_by FROM contracted_service_contract
          WHERE contracted_service_id = $1 AND superseded_at IS NOT NULL ORDER BY superseded_reason, valid`, [service])).rows;
    const total = async (service: string): Promise<number> =>
      (await pool.query(`SELECT count(*)::int AS n FROM contracted_service_contract WHERE contracted_service_id = $1`, [service])).rows[0].n;

    beforeEach(async () => {
      await limpar(pool);
      await pool.query(`DELETE FROM contracted_service_providers WHERE worker_id = $1`, [workerId]);
      provA = await criarPagador(pool, 'OBRA_SOCIAL');
      provB = await criarPagador(pool, 'PREPAGA');
      cA1 = await criarContrato(pool, provA);
      cA2 = await criarContrato(pool, provA);
      cB1 = await criarContrato(pool, provB);
      cBR = await criarContrato(pool, provA, 'BR');
      patient = await criarPaciente(pool, 'AR');
      s1 = await criarServico(pool, patient);
      semVinculo = await criarServico(pool, patient);
      sOutro = await criarServico(pool, await criarPaciente(pool, 'AR'));
      await vincular(pool, s1, cA1, vigencia('2020-01-01'));
    });

    // ── 153 end ─────────────────────────────────────────────────────────────────────────────────────────────────────

    describe('#153 POST …/contract-link/end', () => {
      it('200 devolve o serviço PROJETADO (`data`), fecha o vivo com `validTo` inclusivo, marca `ENDED` com o autor e o KMS (passthrough) decifra o prestador antigo', async () => {
        await pool.query(`INSERT INTO contracted_service_providers (service_id, worker_id, weekly_hours, created_by, updated_by) VALUES ($1, $2, 10, 'crl2', 'crl2')`, [s1, workerId]);
        const res = await api.post(url('end'), { validTo: '2099-12-31' }, admin);
        expect(res.status).toBe(200);
        expect(res.data.success).toBe(true);
        expect(res.data.data).toMatchObject({ id: s1 });
        expect(res.data.data.payer).toMatchObject({ state: 'LINKED', validFrom: '2020-01-01', validTo: '2099-12-31' });
        // KMS: o nome vem DECIFRADO (base64 → texto) pelo caminho de teste; nunca o valor cifrado.
        expect(res.data.data.providers).toHaveLength(1);
        expect(res.data.data.providers[0]).toMatchObject({ workerId, workerName: 'Prestador Sintetico', active: true });
        expect(JSON.stringify(res.data)).not.toContain(Buffer.from('Sintetico').toString('base64'));

        expect(await vivosDe(s1)).toEqual([{ contract: cA1, valid: '[2020-01-01,2100-01-01)', recorded_by: admin.uid }]);
        expect(await marcadas(s1)).toEqual([{ superseded_reason: 'ENDED', superseded_by: admin.uid }]);
      });

      it('chaves do `data` projetado (contrato do corpo que o serviço novo repete)', async () => {
        const res = await api.post(url('end'), { validTo: '2025-12-31' }, admin);
        expect(res.status).toBe(200);
        expect(Object.keys(res.data.data).sort()).toEqual([
          'active', 'addressId', 'asOf', 'authorization', 'careLocation', 'country', 'coverageMatch', 'createdAt', 'dailyObs', 'deviceTypes',
          'endedAt', 'guardShift', 'id', 'liveVacancy', 'liveVacancyRedacted', 'patientId', 'payer', 'payerHistory', 'paymentDay', 'price',
          'professionalProfile', 'providerAgeBand', 'providers', 'providersNeeded', 'requiredExperience', 'requiredProfessions', 'requiredSex',
          'schedule', 'scheduleHours', 'serviceCode', 'startDate', 'supervisionFrequency', 'tax', 'updatedAt', 'workSchedule', 'workerAttributes',
        ]);
      });

      it('LISTA: aceita `validTo` no passado distante (não há trava de "hoje") se couber dentro do trecho vivo', async () => {
        const res = await api.post(url('end'), { validTo: '2020-01-02' }, admin);
        expect(res.status).toBe(200);
        expect(res.data.data.payer.state).toBe('NO_CONTRACT'); // vínculo já encerrado hoje: o serviço projeta SEM pagador vigente
        expect((await vivosDe(s1))[0].valid).toBe('[2020-01-01,2020-01-03)');
      });

      it('422 `LINK_RANGE_INVALID` sem escrita: `validTo` antes do início do vivo, e `validTo` igual/depois do fim do vivo fechado', async () => {
        const antes = await api.post(url('end'), { validTo: '2019-12-31' }, admin);
        expect([antes.status, antes.data.code]).toEqual([422, 'LINK_RANGE_INVALID']);
        await api.post(url('end'), { validTo: '2025-12-31' }, admin); // fecha em 2025-12-31 (fim exclusivo 2026-01-01)
        const depois = await api.post(url('end'), { validTo: '2026-01-01' }, admin);
        expect([depois.status, depois.data.code]).toEqual([422, 'LINK_RANGE_INVALID']);
        expect(await vivosDe(s1)).toEqual([{ contract: cA1, valid: '[2020-01-01,2026-01-01)', recorded_by: admin.uid }]);
        expect(await marcadas(s1)).toEqual([{ superseded_reason: 'ENDED', superseded_by: admin.uid }]);
      });

      it('404 `NO_LIVE_LINK` quando o serviço não tem vínculo vivo; 404 `SERVICE_NOT_FOUND` para serviço inexistente e para serviço de OUTRO paciente', async () => {
        const sem = await api.post(url('end', semVinculo), { validTo: '2025-12-31' }, admin);
        expect([sem.status, sem.data.code, sem.data.success]).toEqual([404, 'NO_LIVE_LINK', false]);
        const nada = await api.post(url('end', UUID_INEXISTENTE), { validTo: '2025-12-31' }, admin);
        expect([nada.status, nada.data.code]).toEqual([404, 'SERVICE_NOT_FOUND']);
        const alheio = await api.post(url('end', sOutro), { validTo: '2025-12-31' }, admin);
        expect([alheio.status, alheio.data.code]).toEqual([404, 'SERVICE_NOT_FOUND']);
        expect(await total(s1)).toBe(1);
      });

      it('400 sem escrita: params que não são UUID (`Invalid params`); corpo sem `validTo`, campo extra (`.strict()`) e data fora da forma (`Invalid body` + `details.fields`)', async () => {
        const params = await api.post(url('end', 'nao-uuid'), { validTo: '2025-12-31' }, admin);
        expect([params.status, params.data]).toEqual([400, { success: false, error: 'Invalid params' }]);
        for (const body of [{}, { validTo: '2025-12-31', extra: 1 }, { validTo: '31/12/2025' }, { validTo: '2025-02-30' }]) {
          const res = await api.post(url('end'), body, admin);
          expect(res.status).toBe(400);
          expect(res.data).toMatchObject({ success: false, error: 'Invalid body' });
          expect(res.data.details).toHaveProperty('fields');
        }
        expect(await total(s1)).toBe(1);
        expect((await vivosDe(s1))[0].valid).toBe('[2020-01-01,)');
      });

      it('autorização: 401 sem token e o banco não muda; LISTA: recrutadora PASSA (200) com o engine ABAC desligado — a célula `patient_services:update` não leva `untilEnforced: admin`', async () => {
        const sem = await api.post(url('end'), { validTo: '2025-12-31' });
        expect(sem.status).toBe(401);
        expect((await vivosDe(s1))[0].valid).toBe('[2020-01-01,)');
        const rec = await api.post(url('end'), { validTo: '2025-12-31' }, recrutadora);
        expect(rec.status).toBe(200);
        expect((await vivosDe(s1))[0].valid).toBe('[2020-01-01,2026-01-01)');
      });
    });

    // ── 154 supersede ───────────────────────────────────────────────────────────────────────────────────────────────

    describe('#154 POST …/contract-link/supersede', () => {
      it('200 SWITCHED: devolve o serviço projetado, marca o vivo `SWITCHED` com o autor, reinsere o trecho anterior `[início, validFrom)` e insere o novo; KMS (passthrough) decifra o prestador', async () => {
        await pool.query(`INSERT INTO contracted_service_providers (service_id, worker_id, weekly_hours, created_by, updated_by) VALUES ($1, $2, 10, 'crl2', 'crl2')`, [s1, workerId]);
        const res = await api.post(url('supersede'), { reason: 'SWITCHED', contractId: cA2, validFrom: '2024-06-01' }, admin);
        expect(res.status).toBe(200);
        expect(res.data.success).toBe(true);
        expect(res.data.data).toMatchObject({ id: s1 });
        expect(res.data.data.payer).toMatchObject({ state: 'LINKED', validFrom: '2024-06-01', validTo: null });
        expect(res.data.data.payer.names).toMatchObject({ contractId: cA2, providerCode: provA });
        expect(res.data.data.providers[0]).toMatchObject({ workerId, workerName: 'Prestador Sintetico' });

        expect(await vivosDe(s1)).toEqual([
          { contract: cA1, valid: '[2020-01-01,2024-06-01)', recorded_by: admin.uid },
          { contract: cA2, valid: '[2024-06-01,)', recorded_by: admin.uid },
        ]);
        expect(await marcadas(s1)).toEqual([{ superseded_reason: 'SWITCHED', superseded_by: admin.uid }]);
      });

      it('200 CORRECTION: troca o contrato inteiro, sem reinserir o trecho anterior; troca de OUTRO pagador cabe (`providerCode` novo no corpo)', async () => {
        const res = await api.post(url('supersede'), { reason: 'CORRECTION', contractId: cB1, validFrom: '2020-01-01' }, admin);
        expect(res.status).toBe(200);
        expect(res.data.data.payer.names).toMatchObject({ contractId: cB1, providerCode: provB });
        expect(await vivosDe(s1)).toEqual([{ contract: cB1, valid: '[2020-01-01,)', recorded_by: admin.uid }]);
        expect(await marcadas(s1)).toEqual([{ superseded_reason: 'CORRECTION', superseded_by: admin.uid }]);
      });

      it('200 com `validTo`: o novo trecho nasce fechado (`validTo` inclusivo na entrada, exclusivo no banco)', async () => {
        const res = await api.post(url('supersede'), { reason: 'SWITCHED', contractId: cA2, validFrom: '2024-06-01', validTo: '2024-12-31' }, admin);
        expect(res.status).toBe(200);
        expect((await vivosDe(s1)).map((v) => v.valid)).toEqual(['[2020-01-01,2024-06-01)', '[2024-06-01,2025-01-01)']);
      });

      it('422 `SAME_START_USE_CORRECTION` (SWITCHED no mesmo início) e 422 `LINK_RANGE_INVALID` (SWITCHED antes do início); nada muda', async () => {
        const igual = await api.post(url('supersede'), { reason: 'SWITCHED', contractId: cA2, validFrom: '2020-01-01' }, admin);
        expect([igual.status, igual.data.code]).toEqual([422, 'SAME_START_USE_CORRECTION']);
        const antes = await api.post(url('supersede'), { reason: 'SWITCHED', contractId: cA2, validFrom: '2019-01-01' }, admin);
        expect([antes.status, antes.data.code]).toEqual([422, 'LINK_RANGE_INVALID']);
        expect(await vivosDe(s1)).toEqual([{ contract: cA1, valid: '[2020-01-01,)', recorded_by: 'qa058a' }]);
        expect(await marcadas(s1)).toEqual([]);
      });

      it('404 `CONTRACT_NOT_FOUND`, `NO_LIVE_LINK` e `SERVICE_NOT_FOUND` (inexistente e de outro paciente); nada muda', async () => {
        const corpo = { reason: 'SWITCHED', contractId: cA2, validFrom: '2024-06-01' };
        const semContrato = await api.post(url('supersede'), { ...corpo, contractId: UUID_INEXISTENTE }, admin);
        expect([semContrato.status, semContrato.data.code]).toEqual([404, 'CONTRACT_NOT_FOUND']);
        const semVivo = await api.post(url('supersede', semVinculo), corpo, admin);
        expect([semVivo.status, semVivo.data.code]).toEqual([404, 'NO_LIVE_LINK']);
        const nada = await api.post(url('supersede', UUID_INEXISTENTE), corpo, admin);
        expect([nada.status, nada.data.code]).toEqual([404, 'SERVICE_NOT_FOUND']);
        const alheio = await api.post(url('supersede', sOutro), corpo, admin);
        expect([alheio.status, alheio.data.code]).toEqual([404, 'SERVICE_NOT_FOUND']);
        expect(await total(s1)).toBe(1);
      });

      it('422 do banco com o código no corpo: contrato de OUTRO país (`COUNTRY_MISMATCH`); nada muda', async () => {
        const res = await api.post(url('supersede'), { reason: 'CORRECTION', contractId: cBR, validFrom: '2020-01-01' }, admin);
        expect([res.status, res.data.code]).toEqual([422, 'COUNTRY_MISMATCH']);
        expect(await vivosDe(s1)).toEqual([{ contract: cA1, valid: '[2020-01-01,)', recorded_by: 'qa058a' }]);
        expect(await marcadas(s1)).toEqual([]);
      });

      it('400 sem escrita: params que não são UUID; `reason` fora de CORRECTION/SWITCHED, sem `contractId`, `contractId` não-UUID, campo extra e `validTo` antes de `validFrom`', async () => {
        const params = await api.post(url('supersede', 'nao-uuid'), { reason: 'SWITCHED', contractId: cA2, validFrom: '2024-06-01' }, admin);
        expect([params.status, params.data]).toEqual([400, { success: false, error: 'Invalid params' }]);
        const base = { reason: 'SWITCHED', contractId: cA2, validFrom: '2024-06-01' };
        for (const body of [
          { ...base, reason: 'ENDED' }, { reason: 'SWITCHED', validFrom: '2024-06-01' }, { ...base, contractId: 'x' },
          { ...base, extra: 1 }, { ...base, validTo: '2024-05-31' },
        ]) {
          const res = await api.post(url('supersede'), body, admin);
          expect(res.status).toBe(400);
          expect(res.data).toMatchObject({ success: false, error: 'Invalid body' });
          expect(res.data.details).toHaveProperty('fields');
        }
        const range = await api.post(url('supersede'), { ...base, validTo: '2024-05-31' }, admin);
        expect(range.data.details.fields).toEqual(['validTo']);
        expect(await total(s1)).toBe(1);
      });

      it('autorização: 401 sem token e o banco não muda; LISTA: recrutadora PASSA (200), como no `end` (mesma célula `patient_services:update`)', async () => {
        const corpo = { reason: 'SWITCHED', contractId: cA2, validFrom: '2024-06-01' };
        expect((await api.post(url('supersede'), corpo)).status).toBe(401);
        expect(await total(s1)).toBe(1);
        const rec = await api.post(url('supersede'), corpo, recrutadora);
        expect(rec.status).toBe(200);
        expect(await total(s1)).toBe(3);
      });
    });
  });
});
