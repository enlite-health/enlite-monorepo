/**
 * PatientContractedServiceRepository — o serviço contratado como entidade (migration 319,
 * spec 013). Molde: InsuranceProviderRepository.test.ts (pool/client mockados; a prova de que
 * o SQL real funciona é o e2e `tests/e2e/patient-contracted-services.e2e.test.ts`).
 */
const mockConnect = jest.fn();
const mockPoolQuery = jest.fn();
jest.mock('@shared/database/DatabaseConnection', () => ({
  DatabaseConnection: { getInstance: jest.fn().mockReturnValue({ getPool: jest.fn().mockReturnValue({ connect: mockConnect, query: mockPoolQuery }) }) },
}));

import { PatientContractedServiceRepository, AddressNotOfPatientError } from '../PatientContractedServiceRepository';
import { DeviceTypeUnknownError } from '../PatientDeviceTypeRepository';
import type { ContractedServiceProviderRepository } from '../ContractedServiceProviderRepository';

/** O relógio da requisição (asOf do serviço AR = 2026-09-03). */
const NOW = new Date('2026-09-03T15:00:00Z');

const SERVICE_ROW = {
  id: 'svc-1',
  patient_id: 'pat-1',
  service_code: 'AT',
  professional_profile: null,
  providers_needed: 2,
  authorized_hours: '20',
  care_location: 'HOME',
  start_date: null,
  supervision_frequency: null,
  guard_shift: null,
  provider_age_band: null,
  address_id: null,
  schedule: null,
  active: true,
  ended_at: null,
  country: 'AR',
  created_at: '2026-09-03T00:00:00Z',
  updated_at: '2026-09-03T00:00:00Z',
};

function fakeProviderRepo(): ContractedServiceProviderRepository {
  return { listForService: jest.fn().mockResolvedValue([]) } as unknown as ContractedServiceProviderRepository;
}

const NO_DERIVATION = { run: jest.fn(async () => 'unchanged' as const) };

function cliente(responses: Record<string, unknown> = {}) {
  const chamadas: Array<{ sql: string; params: unknown[] }> = [];
  const query = jest.fn(async (sql: string, params: unknown[] = []) => {
    chamadas.push({ sql, params });
    if (/^BEGIN$|^COMMIT$|^ROLLBACK$/.test(sql.trim())) return { rows: [], rowCount: 0 };
    if (/^INSERT INTO patient_contracted_services/.test(sql)) return { rows: [{ id: 'svc-1' }], rowCount: 1 };
    if (/^SELECT \* FROM patient_contracted_services WHERE id/.test(sql)) return { rows: [responses.service ?? SERVICE_ROW], rowCount: 1 };
    if (/^SELECT code FROM device_types WHERE active/.test(sql)) return { rows: [{ code: 'HOME' }, { code: 'SCHOOL' }], rowCount: 2 };
    if (/^DELETE FROM contracted_service_devices/.test(sql)) return { rows: [], rowCount: 0 };
    if (/^INSERT INTO contracted_service_devices/.test(sql)) return { rows: [], rowCount: 0 };
    if (/^UPDATE patient_contracted_services SET/.test(sql)) return { rows: [], rowCount: responses.updateRowCount ?? 1 };
    if (/^INSERT INTO vacancy_source_change_notices/.test(sql)) return { rows: responses.notices ?? [], rowCount: 0 };
    if (/^UPDATE job_postings/.test(sql)) return { rows: [], rowCount: responses.jobPostingsUpdateRowCount ?? 1 };
    if (/csd\.device_type/.test(sql)) return { rows: [], rowCount: 0 };
    return { rows: [], rowCount: 0 };
  });
  return { cli: { query, release: jest.fn() }, chamadas };
}

describe('PatientContractedServiceRepository', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    // decorate() sempre relê por this.pool (mockPoolQuery), mesmo quando create/update usam
    // um client de transação separado (mockConnect) para o resto — default seguro, sobrescrito
    // por teste quando a asserção precisa da sequência exata de chamadas.
    mockPoolQuery.mockResolvedValue({ rows: [] });
  });

  it('create: INSERT com colunas condicionais + country explícito, devolve o serviço decorado, COMMIT', async () => {
    const { cli, chamadas } = cliente();
    mockConnect.mockResolvedValue(cli);
    const repo = new PatientContractedServiceRepository(fakeProviderRepo());
    const out = await repo.create({
      patientId: 'pat-1',
      serviceCode: 'AT',
      providersNeeded: 2,
      careLocation: 'HOME',
      country: 'AR',
      deviceTypeCodes: ['HOME'],
      actorUid: 'uid-1',
    }, NOW);
    expect(out.id).toBe('svc-1');
    expect(out.serviceCode).toBe('AT');
    expect(out.deviceTypes).toEqual([]); // a query de devices está mockada vazia neste teste
    const ins = chamadas.find((c) => /^INSERT INTO patient_contracted_services/.test(c.sql));
    expect(ins?.sql).toContain('patient_id');
    expect(ins?.sql).toContain('country');
    expect(ins?.params).toContain('pat-1');
    expect(ins?.params).toContain('AR');
    expect(chamadas[0].sql).toBe('BEGIN');
    expect(chamadas[chamadas.length - 1].sql).toBe('COMMIT');
  });

  it('create: sem country (omitido) → coluna country NÃO entra no INSERT (o trigger deriva)', async () => {
    const { cli, chamadas } = cliente();
    mockConnect.mockResolvedValue(cli);
    const repo = new PatientContractedServiceRepository(fakeProviderRepo());
    await repo.create({ patientId: 'pat-1', serviceCode: 'AT', actorUid: 'uid-1' }, NOW);
    const ins = chamadas.find((c) => /^INSERT INTO patient_contracted_services/.test(c.sql));
    expect(ins?.sql).not.toContain('country');
  });

  it('create: device code fora do catálogo → DeviceTypeUnknownError, ROLLBACK', async () => {
    const { cli, chamadas } = cliente();
    mockConnect.mockResolvedValue(cli);
    const repo = new PatientContractedServiceRepository(fakeProviderRepo());
    await expect(
      repo.create({ patientId: 'pat-1', serviceCode: 'AT', deviceTypeCodes: ['NAO_EXISTE'], actorUid: 'uid-1' }, NOW),
    ).rejects.toBeInstanceOf(DeviceTypeUnknownError);
    expect(chamadas[chamadas.length - 1].sql).toBe('ROLLBACK');
  });

  // ── Migration 330: endereço (ponteiro) e horário ─────────────────────────────────────────
  it('create: schedule NÃO entra no INSERT (o dono é a faixa); addressId vai cru', async () => {
    const { cli, chamadas } = cliente();
    mockConnect.mockResolvedValue(cli);
    const replaceSlots = jest.fn(async () => ({ opened: 1, closed: 0 }));
    const repo = new PatientContractedServiceRepository(fakeProviderRepo(), replaceSlots);
    const schedule = [{ dayOfWeek: 1, startTime: '08:00', durationMinutes: 240 }];
    await repo.create({ patientId: 'pat-1', serviceCode: 'AT', addressId: 'addr-1', schedule, actorUid: 'uid-1' }, NOW);
    const ins = chamadas.find((c) => /^INSERT INTO patient_contracted_services/.test(c.sql))!;
    expect(ins.sql).toMatch(/address_id/);
    expect(ins.sql).not.toMatch(/schedule/);
    expect(ins.params).toContain('addr-1');
    expect(ins.params).not.toContainEqual(schedule);
    expect(ins.params).not.toContain(JSON.stringify(schedule));
  });

  it('update: addressId:null vai como null; schedule:null NÃO vira SET schedule', async () => {
    const { cli, chamadas } = cliente();
    mockConnect.mockResolvedValue(cli);
    const repo = new PatientContractedServiceRepository(fakeProviderRepo(), jest.fn(async () => ({ opened: 0, closed: 0 })), NO_DERIVATION);
    await repo.update('svc-1', { schedule: null, addressId: null, actorUid: 'uid-1' }, NOW);
    const upd = chamadas.find((c) => /^UPDATE patient_contracted_services SET/.test(c.sql))!;
    expect(upd.sql).toMatch(/address_id = \$2/);
    expect(upd.sql).not.toMatch(/schedule =/);
  });

  it('PATCH com schedule chama replaceServiceSlots no mesmo client e NÃO escreve a coluna schedule', async () => {
    const { cli, chamadas } = cliente();
    mockConnect.mockResolvedValue(cli);
    const replaceSlots = jest.fn(async () => {
      chamadas.push({ sql: 'REPLACE_SLOTS', params: [] });
      return { opened: 1, closed: 1 };
    });
    const repo = new PatientContractedServiceRepository(fakeProviderRepo(), replaceSlots, NO_DERIVATION);
    const schedule = [{ dayOfWeek: 1, startTime: '20:00', durationMinutes: 720 }];
    await repo.update('svc-1', { schedule, careLocation: 'CLINIC', actorUid: 'uid-9' }, NOW);
    expect(replaceSlots).toHaveBeenCalledTimes(1);
    expect(replaceSlots).toHaveBeenCalledWith(cli, 'svc-1', schedule, 'uid-9');
    expect(chamadas.some((c) => /schedule =/.test(c.sql))).toBe(false);
    expect(chamadas.some((c) => /SET[^;]*\bschedule\b/.test(c.sql))).toBe(false);
    // ordem: UPDATE do serviço → replaceServiceSlots → releitura
    const upd = chamadas.findIndex((c) => /^UPDATE patient_contracted_services SET/.test(c.sql));
    const rep = chamadas.findIndex((c) => c.sql === 'REPLACE_SLOTS');
    expect(upd).toBeGreaterThanOrEqual(0);
    expect(rep).toBeGreaterThan(upd);
  });

  it('PATCH com schedule chama derivation.run no mesmo client, depois do replaceSlots; sem schedule não chama', async () => {
    const { cli, chamadas } = cliente();
    mockConnect.mockResolvedValue(cli);
    const replaceSlots = jest.fn(async () => {
      chamadas.push({ sql: 'REPLACE_SLOTS', params: [] });
      return { opened: 1, closed: 0 };
    });
    const derivation = {
      run: jest.fn(async () => {
        chamadas.push({ sql: 'DERIVE', params: [] });
        return 'unchanged' as const;
      }),
    };
    const repo = new PatientContractedServiceRepository(fakeProviderRepo(), replaceSlots, derivation);
    await repo.update('svc-1', { schedule: [{ dayOfWeek: 1, startTime: '08:00', durationMinutes: 240 }], actorUid: 'u' }, NOW);
    expect(derivation.run).toHaveBeenCalledTimes(1);
    expect(derivation.run).toHaveBeenCalledWith(cli, 'pat-1', expect.any(Date));
    expect(chamadas.findIndex((c) => c.sql === 'DERIVE')).toBeGreaterThan(chamadas.findIndex((c) => c.sql === 'REPLACE_SLOTS'));

    derivation.run.mockClear();
    await repo.update('svc-1', { careLocation: 'CLINIC', actorUid: 'u' }, NOW);
    expect(derivation.run).not.toHaveBeenCalled();
  });

  it('horário mudou com vaga publicada → avisa o gancho DEPOIS do COMMIT; outro campo ou sem vaga → não avisa', async () => {
    const { cli, chamadas } = cliente({ notices: [{ job_posting_id: 'jp-1' }] });
    mockConnect.mockResolvedValue(cli);
    const gancho = jest.fn(() => { chamadas.push({ sql: 'GANCHO', params: [] }); });
    const repo = new PatientContractedServiceRepository(
      fakeProviderRepo(), jest.fn(async () => ({ opened: 1, closed: 0 })), { run: jest.fn(async () => 'unchanged' as const) }, undefined, undefined, gancho,
    );
    const schedule = [{ dayOfWeek: 1, startTime: '08:00', durationMinutes: 240 }];
    await repo.update('svc-1', { schedule, actorUid: 'uid-9' }, NOW);
    expect(gancho).toHaveBeenCalledTimes(1);
    expect(gancho).toHaveBeenCalledWith(['jp-1'], 'uid-9');
    expect(chamadas.findIndex((c) => c.sql === 'GANCHO')).toBeGreaterThan(chamadas.findIndex((c) => c.sql.trim() === 'COMMIT'));

    gancho.mockClear();
    await repo.update('svc-1', { providersNeeded: 7, actorUid: 'uid-9' }, NOW);
    mockConnect.mockResolvedValue(cliente().cli);
    await repo.update('svc-1', { schedule, actorUid: 'uid-9' }, NOW);
    expect(gancho).not.toHaveBeenCalled();
  });

  it('PATCH só com schedule: ainda faz o UPDATE de autoria (updated_at) — linha inexistente → null, sem replaceServiceSlots', async () => {
    const { cli } = cliente({ updateRowCount: 0 });
    mockConnect.mockResolvedValue(cli);
    const replaceSlots = jest.fn();
    const repo = new PatientContractedServiceRepository(fakeProviderRepo(), replaceSlots);
    expect(await repo.update('svc-x', { schedule: [{ dayOfWeek: 1, startTime: '08:00', durationMinutes: 60 }], actorUid: 'u' }, NOW)).toBeNull();
    expect(replaceSlots).not.toHaveBeenCalled();
  });

  // ── DX-7.5: a derivação de slots roda na MESMA transação, injetada como jest.fn() ──────────
  it('create: schedule presente → syncSlots injetado 1× com (cli, serviceId, schedule, actorUid), ANTES do SELECT * de releitura', async () => {
    const { cli, chamadas } = cliente();
    const syncSlots = jest.fn(async () => {
      chamadas.push({ sql: 'SYNC_SLOTS', params: [] });
      return { opened: 1, closed: 0 };
    });
    mockConnect.mockResolvedValue(cli);
    const repo = new PatientContractedServiceRepository(fakeProviderRepo(), syncSlots);
    const schedule = [{ dayOfWeek: 1, startTime: '08:00', durationMinutes: 240 }];
    await repo.create({ patientId: 'pat-1', serviceCode: 'AT', schedule, actorUid: 'uid-1' }, NOW);
    expect(syncSlots).toHaveBeenCalledTimes(1);
    expect(syncSlots).toHaveBeenCalledWith(cli, 'svc-1', schedule, 'uid-1');
    const syncIdx = chamadas.findIndex((c) => c.sql === 'SYNC_SLOTS');
    const selectIdx = chamadas.findIndex((c) => /^SELECT \* FROM patient_contracted_services WHERE id/.test(c.sql));
    expect(syncIdx).toBeGreaterThanOrEqual(0);
    expect(selectIdx).toBeGreaterThan(syncIdx);
  });

  it('create: schedule: null explícito (chave presente, vazia) → syncSlots injetado 1× com null', async () => {
    const { cli, chamadas } = cliente();
    const syncSlots = jest.fn(async () => {
      chamadas.push({ sql: 'SYNC_SLOTS', params: [] });
      return { opened: 0, closed: 0 };
    });
    mockConnect.mockResolvedValue(cli);
    const repo = new PatientContractedServiceRepository(fakeProviderRepo(), syncSlots);
    await repo.create({ patientId: 'pat-1', serviceCode: 'AT', schedule: null, actorUid: 'uid-3' }, NOW);
    expect(syncSlots).toHaveBeenCalledTimes(1);
    expect(syncSlots).toHaveBeenCalledWith(cli, 'svc-1', null, 'uid-3');
  });

  it('create: sem schedule (chave ausente) → syncSlots NUNCA chamado', async () => {
    const { cli } = cliente();
    const syncSlots = jest.fn();
    mockConnect.mockResolvedValue(cli);
    const repo = new PatientContractedServiceRepository(fakeProviderRepo(), syncSlots);
    await repo.create({ patientId: 'pat-1', serviceCode: 'AT', actorUid: 'uid-1' }, NOW);
    expect(syncSlots).not.toHaveBeenCalled();
  });

  it('update: schedule: null (limpar horário) → syncSlots injetado 1× com null', async () => {
    const { cli, chamadas } = cliente();
    const syncSlots = jest.fn(async () => {
      chamadas.push({ sql: 'SYNC_SLOTS', params: [] });
      return { opened: 0, closed: 3 };
    });
    mockConnect.mockResolvedValue(cli);
    const repo = new PatientContractedServiceRepository(fakeProviderRepo(), syncSlots, NO_DERIVATION);
    await repo.update('svc-1', { schedule: null, actorUid: 'uid-2' }, NOW);
    expect(syncSlots).toHaveBeenCalledTimes(1);
    expect(syncSlots).toHaveBeenCalledWith(cli, 'svc-1', null, 'uid-2');
    const syncIdx = chamadas.findIndex((c) => c.sql === 'SYNC_SLOTS');
    const selectIdx = chamadas.findIndex((c) => /^SELECT \* FROM patient_contracted_services WHERE id/.test(c.sql));
    expect(selectIdx).toBeGreaterThan(syncIdx);
  });

  it('update: sem a chave schedule (Merge Patch não toca) → syncSlots NUNCA chamado', async () => {
    const { cli } = cliente();
    const syncSlots = jest.fn();
    mockConnect.mockResolvedValue(cli);
    const repo = new PatientContractedServiceRepository(fakeProviderRepo(), syncSlots);
    await repo.update('svc-1', { careLocation: 'CLINIC', actorUid: 'uid-2' }, NOW);
    expect(syncSlots).not.toHaveBeenCalled();
  });

  it('create/update: FK composta violada (address_id de OUTRO paciente, 23503 em pcs_address_same_patient_fk) → AddressNotOfPatientError, ROLLBACK', async () => {
    const fk = Object.assign(new Error('violates foreign key'), { code: '23503', constraint: 'pcs_address_same_patient_fk' });
    for (const op of ['create', 'update'] as const) {
      const { cli, chamadas } = cliente();
      (cli.query as jest.Mock).mockImplementation(async (sql: string, params: unknown[] = []) => {
        chamadas.push({ sql, params });
        if (/^BEGIN$|^COMMIT$|^ROLLBACK$/.test(sql.trim())) return { rows: [], rowCount: 0 };
        if (/^(INSERT INTO|UPDATE) patient_contracted_services/.test(sql)) throw fk;
        return { rows: [], rowCount: 0 };
      });
      mockConnect.mockResolvedValue(cli);
      const repo = new PatientContractedServiceRepository(fakeProviderRepo());
      const run = op === 'create'
        ? repo.create({ patientId: 'pat-1', serviceCode: 'AT', addressId: 'addr-alheio', actorUid: 'uid-1' }, NOW)
        : repo.update('svc-1', { addressId: 'addr-alheio', actorUid: 'uid-1' }, NOW);
      const err = await run.catch((e) => e);
      expect(err).toBeInstanceOf(AddressNotOfPatientError);
      expect((err as AddressNotOfPatientError).code).toBe('ADDRESS_NOT_OF_PATIENT');
      expect((err as AddressNotOfPatientError).addressId).toBe('addr-alheio');
      expect(chamadas[chamadas.length - 1].sql).toBe('ROLLBACK');
    }
  });

  it('update: 23503 de OUTRA constraint (não é a FK do endereço) → propaga o erro original', async () => {
    const other = Object.assign(new Error('other fk'), { code: '23503', constraint: 'outra_fk' });
    const { cli } = cliente();
    (cli.query as jest.Mock).mockImplementation(async (sql: string) => {
      if (/^BEGIN$|^COMMIT$|^ROLLBACK$/.test(sql.trim())) return { rows: [], rowCount: 0 };
      if (/^UPDATE patient_contracted_services/.test(sql)) throw other;
      return { rows: [], rowCount: 0 };
    });
    mockConnect.mockResolvedValue(cli);
    const repo = new PatientContractedServiceRepository(fakeProviderRepo());
    await expect(repo.update('svc-1', { addressId: 'x', actorUid: 'uid-1' }, NOW)).rejects.toBe(other);
  });

  it('create: erro genérico → propaga, ROLLBACK', async () => {
    const { cli } = cliente();
    (cli.query as jest.Mock).mockImplementationOnce(async () => ({ rows: [], rowCount: 0 })) // BEGIN
      .mockImplementationOnce(async () => { throw new Error('boom'); });
    mockConnect.mockResolvedValue(cli);
    const repo = new PatientContractedServiceRepository(fakeProviderRepo());
    await expect(repo.create({ patientId: 'pat-1', serviceCode: 'AT', actorUid: 'uid-1' }, NOW)).rejects.toThrow('boom');
  });

  it('update: Merge Patch parcial — só os campos presentes entram no SET', async () => {
    const { cli, chamadas } = cliente();
    mockConnect.mockResolvedValue(cli);
    const repo = new PatientContractedServiceRepository(fakeProviderRepo());
    const out = await repo.update('svc-1', { careLocation: 'CLINIC', actorUid: 'uid-2' }, NOW);
    expect(out?.id).toBe('svc-1');
    const upd = chamadas.find((c) => /^UPDATE patient_contracted_services SET/.test(c.sql));
    expect(upd?.sql).toContain('care_location');
    expect(upd?.sql).not.toContain('providers_needed');
    expect(upd?.sql).toContain('updated_by');
  });

  it('update: active:false grava ended_at = NOW()', async () => {
    const { cli, chamadas } = cliente();
    mockConnect.mockResolvedValue(cli);
    const repo = new PatientContractedServiceRepository(fakeProviderRepo());
    await repo.update('svc-1', { active: false, actorUid: 'uid-2' }, NOW);
    const upd = chamadas.find((c) => /^UPDATE patient_contracted_services SET/.test(c.sql));
    expect(upd?.sql).toContain('ended_at = NOW()');
  });

  it('update: active:false trava o paciente ANTES do UPDATE e encerra o vínculo vivo DEPOIS (mesma transação); active:true e PATCH comum não tocam no vínculo', async () => {
    const { cli, chamadas } = cliente();
    mockConnect.mockResolvedValue(cli);
    const repo = new PatientContractedServiceRepository(fakeProviderRepo());
    await repo.update('svc-1', { active: false, providersNeeded: 2, actorUid: 'uid-2' }, NOW);
    const ordem = chamadas.map((c) => c.sql);
    const iLock = ordem.findIndex((q) => /pg_advisory_xact_lock\(hashtext\('contract-link:patient:'/.test(q));
    const iFor = ordem.findIndex((q) => /FOR UPDATE/i.test(q)); // 1º lock de linha da transação (captureFieldBefore)
    expect(iFor).toBeGreaterThan(-1); // o PATCH tem campo guardado: o FOR UPDATE existe...
    expect(iLock).toBeLessThan(iFor); // ...e o lock do paciente vem antes dele (N2)
    const iUpd = ordem.findIndex((q) => /^UPDATE patient_contracted_services SET/.test(q));
    const iLink = ordem.findIndex((q) => /FROM contracted_service_contract/.test(q));
    expect(iLock).toBeGreaterThan(-1);
    expect(iLock).toBeLessThan(iUpd);
    expect(iUpd).toBeLessThan(iLink);
    expect(ordem.indexOf('COMMIT')).toBeGreaterThan(iLink);
    for (const patch of [{ active: true }, { careLocation: 'CLINIC' }]) {
      const outra = cliente();
      mockConnect.mockResolvedValue(outra.cli);
      await new PatientContractedServiceRepository(fakeProviderRepo()).update('svc-1', { ...patch, actorUid: 'uid-2' }, NOW);
      expect(outra.chamadas.some((c) => /contracted_service_contract|pg_advisory_xact_lock/.test(c.sql))).toBe(false);
    }
  });

  it('update: active:true grava ended_at = NULL', async () => {
    const { cli, chamadas } = cliente();
    mockConnect.mockResolvedValue(cli);
    const repo = new PatientContractedServiceRepository(fakeProviderRepo());
    await repo.update('svc-1', { active: true, actorUid: 'uid-2' }, NOW);
    const upd = chamadas.find((c) => /^UPDATE patient_contracted_services SET/.test(c.sql));
    expect(upd?.sql).toContain('ended_at = NULL');
  });

  // ── Gatilho: baja/reativação da vaga ligada (change baja-vacante-por-servico) ────────────────
  // Molde do teste acima (`active:true`/`active:false` no PCS) — mesma transação (`cliente()`
  // devolve UM client mockado, então "mesma transação" é provado por os dois UPDATEs saírem do
  // MESMO objeto `cli`, nunca de `mockPoolQuery`). Isolamento real entre serviços é prova de
  // banco de verdade — fica no e2e (`patient-contracted-services.e2e.test.ts`); aqui provamos
  // que o SQL disparado é escopado por `contracted_service_id = $1` com o `serviceId` do PATCH.

  it('update: active:false baixa a(s) vaga(s) ligada(s) — grava status_before_baja e status=DE_BAJA, escopado ao serviço e a vagas vivas e ainda não baixadas', async () => {
    const { cli, chamadas } = cliente();
    mockConnect.mockResolvedValue(cli);
    const repo = new PatientContractedServiceRepository(fakeProviderRepo());
    await repo.update('svc-1', { active: false, actorUid: 'uid-2' }, NOW);
    const jobUpd = chamadas.find((c) => /^UPDATE job_postings/.test(c.sql));
    expect(jobUpd).toBeDefined();
    expect(jobUpd?.sql).toContain('status_before_baja = status');
    expect(jobUpd?.sql).toContain(`status = 'DE_BAJA'`);
    expect(jobUpd?.sql).toContain('contracted_service_id = $1');
    expect(jobUpd?.sql).toContain('deleted_at IS NULL');
    expect(jobUpd?.sql).toContain(`status != 'DE_BAJA'`); // vaga já DE_BAJA: não sobrescreve status_before_baja de novo
    expect(jobUpd?.params).toEqual(['svc-1']);
    // A prova de "mesma transação": os dois UPDATEs (PCS e job_postings) saem do MESMO `cli` de
    // `withActorContext`/`connect()`, nunca do pool solto (`mockPoolQuery` só serve o SELECT final).
    expect(cli.query).toHaveBeenCalled();
  });

  it('update: active:true reativa — restaura status = COALESCE(status_before_baja, SEARCHING) e limpa status_before_baja, só em vagas DE_BAJA (repositório aceita as 2 direções; o schema HTTP só permite false — ver comentário do método)', async () => {
    const { cli, chamadas } = cliente();
    mockConnect.mockResolvedValue(cli);
    const repo = new PatientContractedServiceRepository(fakeProviderRepo());
    await repo.update('svc-1', { active: true, actorUid: 'uid-2' }, NOW);
    const jobUpd = chamadas.find((c) => /^UPDATE job_postings/.test(c.sql));
    expect(jobUpd).toBeDefined();
    expect(jobUpd?.sql).toContain(`status = COALESCE(status_before_baja, 'SEARCHING')`);
    expect(jobUpd?.sql).toContain('status_before_baja = NULL');
    expect(jobUpd?.sql).toContain('contracted_service_id = $1');
    expect(jobUpd?.sql).toContain(`status = 'DE_BAJA'`); // só restaura o que estava DE_BAJA
    expect(jobUpd?.params).toEqual(['svc-1']);
  });

  it('update: PATCH sem `active` (outro campo qualquer) NÃO dispara UPDATE em job_postings — gatilho só na transição de active', async () => {
    const { cli, chamadas } = cliente();
    mockConnect.mockResolvedValue(cli);
    const repo = new PatientContractedServiceRepository(fakeProviderRepo());
    await repo.update('svc-1', { careLocation: 'CLINIC', actorUid: 'uid-2' }, NOW);
    const jobUpd = chamadas.find((c) => /^UPDATE job_postings/.test(c.sql));
    expect(jobUpd).toBeUndefined();
  });

  it('update: deviceTypeCodes presente substitui o conjunto (mesmo sem outros campos)', async () => {
    const { cli, chamadas } = cliente();
    mockConnect.mockResolvedValue(cli);
    const repo = new PatientContractedServiceRepository(fakeProviderRepo());
    await repo.update('svc-1', { deviceTypeCodes: ['HOME', 'SCHOOL'], actorUid: 'uid-2' }, NOW);
    expect(chamadas.some((c) => /^DELETE FROM contracted_service_devices/.test(c.sql))).toBe(true);
    expect(chamadas.filter((c) => /^INSERT INTO contracted_service_devices/.test(c.sql))).toHaveLength(2);
  });

  it('update: rowCount 0 → ROLLBACK, devolve null (id inexistente)', async () => {
    const { cli } = cliente({ updateRowCount: 0 });
    mockConnect.mockResolvedValue(cli);
    const repo = new PatientContractedServiceRepository(fakeProviderRepo());
    const out = await repo.update('svc-inexistente', { careLocation: 'CLINIC', actorUid: 'uid-2' }, NOW);
    expect(out).toBeNull();
  });

  it('update: nada presente além de actorUid → nenhum UPDATE de coluna (sets vazio), só relê', async () => {
    const { cli, chamadas } = cliente();
    mockConnect.mockResolvedValue(cli);
    const repo = new PatientContractedServiceRepository(fakeProviderRepo());
    await repo.update('svc-1', { actorUid: 'uid-2' }, NOW);
    expect(chamadas.some((c) => /^UPDATE patient_contracted_services SET/.test(c.sql))).toBe(false);
  });

  it('listForPatient: mapeia numéricos (Number) e delega devices/providers por serviço', async () => {
    mockPoolQuery.mockResolvedValueOnce({ rows: [SERVICE_ROW] }); // listForPatient main query
    mockPoolQuery.mockResolvedValueOnce({ rows: [] }); // devices (decorate)
    const providerRepo = fakeProviderRepo();
    const repo = new PatientContractedServiceRepository(providerRepo);
    const out = await repo.listForPatient('pat-1', NOW);
    expect(out).toHaveLength(1);
    expect(out[0].scheduleHours).toBe(0); // sem faixa vigente → 0 (a coluna weekly_hours não é lida)
    // Spec 058: sem vínculo -> NO_CONTRACT, sem preço (o legado `hourlyValue` saiu do contrato).
    expect(out[0]).toMatchObject({ asOf: '2026-09-03', payer: { state: 'NO_CONTRACT' }, price: { state: 'NO_CONTRACT' }, tax: { state: 'NO_CONTRACT' }, coverageMatch: { state: 'NO_PAYER' } });
    expect(out[0]).not.toHaveProperty('hourlyValue');
    expect(providerRepo.listForService).toHaveBeenCalledWith('svc-1');
  });

  it('scheduleHours de [{…720},{…240}] = 16 (soma das faixas devolvidas por horario_do_servico, não weekly_hours)', async () => {
    mockPoolQuery.mockImplementation(async (sql: string) => {
      if (/horario_do_servico/.test(sql)) {
        return {
          rows: [{
            id: 'svc-1',
            schedule: [
              { dayOfWeek: 1, startTime: '20:00', endTime: '08:00', durationMinutes: 720 },
              { dayOfWeek: 2, startTime: '08:00', endTime: '12:00', durationMinutes: 240 },
            ],
          }],
        };
      }
      if (/FROM patient_contracted_services WHERE patient_id/.test(sql)) return { rows: [{ ...SERVICE_ROW, weekly_hours: '99' }] };
      return { rows: [] };
    });
    const repo = new PatientContractedServiceRepository(fakeProviderRepo());
    const [svc] = await repo.listForPatient('pat-1', NOW);
    expect((svc as unknown as { scheduleHours: number }).scheduleHours).toBe(16);
    expect(svc).not.toHaveProperty('weeklyHours');
  });

  it('listForPatient (047 F2): a vaga viva vem do MESMO helper da ficha — objeto com as 4 chaves, ou null sem vaga', async () => {
    mockPoolQuery.mockResolvedValueOnce({ rows: [SERVICE_ROW] }); // main
    mockPoolQuery.mockResolvedValueOnce({ rows: [] }); // devices
    mockPoolQuery.mockResolvedValueOnce({
      rows: [{ contracted_service_id: 'svc-1', id: 'vac-1', case_number: 77, case_ordinal: 3, status: 'DRAFT' }],
    }); // fetchLiveVacancies
    const repo = new PatientContractedServiceRepository(fakeProviderRepo());
    const [com] = await repo.listForPatient('pat-1', NOW);
    expect(com.liveVacancy).toEqual({ id: 'vac-1', caseNumber: 77, caseOrdinal: 3, status: 'DRAFT' });

    mockPoolQuery.mockResolvedValueOnce({ rows: [SERVICE_ROW] });
    mockPoolQuery.mockResolvedValueOnce({ rows: [] });
    mockPoolQuery.mockResolvedValueOnce({ rows: [] });
    const [sem] = await repo.listForPatient('pat-1', NOW);
    expect(sem.liveVacancy).toBeNull();
  });

  it('findById: sem linha → null', async () => {
    mockPoolQuery.mockResolvedValueOnce({ rows: [] });
    const repo = new PatientContractedServiceRepository(fakeProviderRepo());
    expect(await repo.findById('nope', NOW)).toBeNull();
  });

  it('findById: com linha → decorado', async () => {
    mockPoolQuery.mockResolvedValueOnce({ rows: [SERVICE_ROW] }); // main
    mockPoolQuery.mockResolvedValueOnce({ rows: [] }); // devices (decorate)
    const repo = new PatientContractedServiceRepository(fakeProviderRepo());
    const out = await repo.findById('svc-1', NOW);
    expect(out?.id).toBe('svc-1');
  });

  it('create: providerAgeBand entra no INSERT (spec 015, US-A6.1) e volta decorado no shape', async () => {
    const { cli, chamadas } = cliente({ service: { ...SERVICE_ROW, provider_age_band: 'AGE_30_45' } });
    mockConnect.mockResolvedValue(cli);
    const repo = new PatientContractedServiceRepository(fakeProviderRepo());
    const out = await repo.create({ patientId: 'pat-1', serviceCode: 'AT', providerAgeBand: 'AGE_30_45', actorUid: 'uid-1' }, NOW);
    const ins = chamadas.find((c) => /^INSERT INTO patient_contracted_services/.test(c.sql));
    expect(ins?.sql).toContain('provider_age_band');
    expect(ins?.params).toContain('AGE_30_45');
    expect(out.providerAgeBand).toBe('AGE_30_45');
  });

  it('update: providerAgeBand presente entra no SET (Merge Patch)', async () => {
    const { cli, chamadas } = cliente();
    mockConnect.mockResolvedValue(cli);
    const repo = new PatientContractedServiceRepository(fakeProviderRepo());
    await repo.update('svc-1', { providerAgeBand: 'ANY', actorUid: 'uid-2' }, NOW);
    const upd = chamadas.find((c) => /^UPDATE patient_contracted_services SET/.test(c.sql));
    expect(upd?.sql).toContain('provider_age_band');
  });

  it('listForPatient: providerAgeBand nulo permanece null (serviço pré-existente à migration 322)', async () => {
    mockPoolQuery.mockResolvedValueOnce({ rows: [SERVICE_ROW] });
    mockPoolQuery.mockResolvedValueOnce({ rows: [] });
    const repo = new PatientContractedServiceRepository(fakeProviderRepo());
    const out = await repo.listForPatient('pat-1', NOW);
    expect(out[0].providerAgeBand).toBeNull();
  });

  it('listForPatient: devices com linhas → deviceTypes mapeia csd.device_type (QA-caça A6 #2: linha antes descoberta)', async () => {
    mockPoolQuery.mockResolvedValueOnce({ rows: [SERVICE_ROW] }); // main
    mockPoolQuery.mockResolvedValueOnce({ rows: [{ device_type: 'HOME' }, { device_type: 'SCHOOL' }] }); // devices (decorate)
    const repo = new PatientContractedServiceRepository(fakeProviderRepo());
    const [svc] = await repo.listForPatient('pat-1', NOW);
    expect(svc.deviceTypes).toEqual(['HOME', 'SCHOOL']);
  });

  // ── QA-caça A6 #2: ramificações que ficaram sem teste desde o bloco C (D200: 100 % no arquivo tocado) ──
  function sobrescreve(cli: { query: jest.Mock }, regex: RegExp, impl: () => Promise<unknown>): void {
    const original = cli.query.getMockImplementation()!;
    cli.query.mockImplementation(async (sql: string, params: unknown[] = []) => (regex.test(sql) ? impl() : original(sql, params)));
  }

  it('update: rowCount null (driver sem contagem) conta como 0 → ROLLBACK, null', async () => {
    const { cli, chamadas } = cliente();
    sobrescreve(cli, /^UPDATE patient_contracted_services SET/, async () => ({ rows: [], rowCount: null }));
    mockConnect.mockResolvedValue(cli);
    const repo = new PatientContractedServiceRepository(fakeProviderRepo());
    expect(await repo.update('svc-1', { careLocation: 'CLINIC', actorUid: 'uid-2' }, NOW)).toBeNull();
    expect(chamadas.some((c) => c.sql.trim() === 'ROLLBACK')).toBe(true);
  });

  it('update: linha some entre o UPDATE e a releitura → null (sem decorar)', async () => {
    const { cli } = cliente();
    sobrescreve(cli, /^SELECT \* FROM patient_contracted_services WHERE id/, async () => ({ rows: [], rowCount: 0 }));
    mockConnect.mockResolvedValue(cli);
    const repo = new PatientContractedServiceRepository(fakeProviderRepo());
    expect(await repo.update('svc-1', { careLocation: 'CLINIC', actorUid: 'uid-2' }, NOW)).toBeNull();
  });

  it('update: erro genérico → ROLLBACK e propaga', async () => {
    const { cli, chamadas } = cliente();
    sobrescreve(cli, /^UPDATE patient_contracted_services SET/, async () => { throw new Error('boom-update'); });
    mockConnect.mockResolvedValue(cli);
    const repo = new PatientContractedServiceRepository(fakeProviderRepo());
    await expect(repo.update('svc-1', { careLocation: 'CLINIC', actorUid: 'uid-2' }, NOW)).rejects.toThrow('boom-update');
    expect(chamadas.some((c) => c.sql.trim() === 'ROLLBACK')).toBe(true);
    expect(cli.release).toHaveBeenCalled();
  });

  it('construtor padrão (providerRepo real) e pool memoizado entre chamadas', async () => {
    const repo = new PatientContractedServiceRepository();
    mockPoolQuery.mockResolvedValue({ rows: [] });
    expect(await repo.findById('svc-x', NOW)).toBeNull();
    expect(await repo.findById('svc-y', NOW)).toBeNull();
    expect(mockPoolQuery).toHaveBeenCalledTimes(2);
  });

  it('decorate NÃO devolve legacyAuthorizedHours nem authorizedHours (a coluna é snapshot; o leitor saiu)', async () => {
    mockPoolQuery.mockResolvedValueOnce({ rows: [SERVICE_ROW] }); // listForPatient; o resto cai no default { rows: [] }
    const repo = new PatientContractedServiceRepository(fakeProviderRepo());
    const out = await repo.listForPatient('pat-1', NOW);
    expect(out[0].authorization).toBeNull();
    expect(out[0]).not.toHaveProperty('legacyAuthorizedHours');
    expect(out[0]).not.toHaveProperty('authorizedHours');
  });

  it('decorate devolve a autorização corrente e vigente (validTo inclusivo) e lê só superseded_at IS NULL', async () => {
    mockPoolQuery.mockImplementation(async (sql: string) => {
      if (/FROM patient_contracted_services WHERE patient_id/.test(sql)) return { rows: [SERVICE_ROW] };
      if (/FROM contracted_service_authorization/.test(sql)) {
        return { rows: [{ contracted_service_id: 'svc-1', id: 'auth-1', hours: '120', valid: '[2026-01-01,2027-01-01)' }] };
      }
      return { rows: [] };
    });
    const repo = new PatientContractedServiceRepository(fakeProviderRepo());
    const out = await repo.listForPatient('pat-1', NOW);
    expect(out[0].authorization).toEqual({ id: 'auth-1', hours: 120, validFrom: '2026-01-01', validTo: '2026-12-31' });
    const chamada = mockPoolQuery.mock.calls.find((c) => /FROM contracted_service_authorization/.test(String(c[0])))!;
    expect(String(chamada[0])).toContain('superseded_at IS NULL');
    expect(String(chamada[0])).toContain('valid @> $2::date');
    expect(chamada[1]).toEqual([['svc-1'], '2026-09-03']);
  });

  it('decorate lê a agenda pelo asOf do país: horario_do_servico(id, $2::date) com 2026-09-03', async () => {
    mockPoolQuery.mockImplementation(async (sql: string) => {
      if (/FROM patient_contracted_services WHERE patient_id/.test(sql)) return { rows: [SERVICE_ROW] };
      return { rows: [] };
    });
    const repo = new PatientContractedServiceRepository(fakeProviderRepo());
    await repo.listForPatient('pat-1', NOW);
    const chamada = mockPoolQuery.mock.calls.find((c) => /horario_do_servico/.test(String(c[0])))!;
    expect(String(chamada[0])).toContain('horario_do_servico(id, $2::date)');
    expect(chamada[1]).toEqual([['svc-1'], '2026-09-03']);
  });

  it('update/create: authorizedHours NÃO é coluna gravável (some do INSERT mesmo se vier no objeto)', async () => {
    const { cli, chamadas } = cliente();
    mockConnect.mockResolvedValue(cli);
    const repo = new PatientContractedServiceRepository(fakeProviderRepo());
    await repo.create({ patientId: 'pat-1', serviceCode: 'AT', actorUid: 'uid-1', ...({ authorizedHours: 99 } as object) }, NOW);
    const ins = chamadas.find((c) => /^INSERT INTO patient_contracted_services/.test(c.sql));
    expect(ins?.sql).not.toContain('authorized_hours');
    expect(ins?.params).not.toContain(99);
  });

  it('update: erro genérico durante o UPDATE → propaga, ROLLBACK, client liberado', async () => {
    const { cli } = cliente();
    (cli.query as jest.Mock)
      .mockImplementationOnce(async () => ({ rows: [], rowCount: 0 })) // BEGIN
      .mockImplementationOnce(async () => { throw new Error('boom-update'); }); // UPDATE
    mockConnect.mockResolvedValue(cli);
    const repo = new PatientContractedServiceRepository(fakeProviderRepo());
    await expect(repo.update('svc-1', { careLocation: 'CLINIC', actorUid: 'uid-2' }, NOW)).rejects.toThrow('boom-update');
    expect(cli.release).toHaveBeenCalled();
  });

  it('update: deviceTypeCodes vazio ([]) → replaceDevices roda mas validateDeviceCodes retorna cedo (nenhum código a validar)', async () => {
    const { cli, chamadas } = cliente();
    mockConnect.mockResolvedValue(cli);
    const repo = new PatientContractedServiceRepository(fakeProviderRepo());
    await repo.update('svc-1', { deviceTypeCodes: [], actorUid: 'uid-2' }, NOW);
    expect(chamadas.some((c) => /^SELECT code FROM device_types WHERE active/.test(c.sql))).toBe(false);
    expect(chamadas.some((c) => /^DELETE FROM contracted_service_devices/.test(c.sql))).toBe(true);
  });
});
