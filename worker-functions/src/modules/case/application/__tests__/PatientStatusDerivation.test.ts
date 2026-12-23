/**
 * PatientStatusDerivation — cadeia Fase 15 (DX-15.9, DX-15.12): flag, leitura no client do escritor,
 * a conta da Fase 7 (real, não mockada), a função pura e o mover com o MESMO client.
 */
jest.mock('firebase-functions', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } }));

import * as functions from 'firebase-functions';
import type { PoolClient } from 'pg';
import { PatientStatusDerivation, ASSEMBLED_BY_SYSTEM } from '../PatientStatusDerivation';
import { PatientStatusNotReadyError, PatientStatusTransitionError } from '../PatientStatusWriter';
import type { KanbanServicesRows } from '../../infrastructure/PatientKanbanServicesReader';
import type { ItinerarySlotRow } from '../../infrastructure/PatientItineraryReader';

const PID = '44444444-4444-4444-8444-444444444444';
const NOW = new Date('2026-09-29T15:00:00Z');

/** Faixa de 4 h (08-12); `alocadaDesde` = vigência da alocação ACTIVE, `null` = sem alocação. */
function faixa(serviceId: string, id: string, weekday: number, alocadaDesde: string | null): ItinerarySlotRow {
  return {
    id, contractedServiceId: serviceId, weekday, startTime: '08:00', durationMinutes: 240, endTime: '12:00',
    assignmentId: alocadaDesde ? `as-${id}` : null, workerId: alocadaDesde ? 'w1' : null, applicationId: alocadaDesde ? 'app1' : null,
    validFrom: alocadaDesde, validTo: null, status: alocadaDesde ? 'ACTIVE' : null,
  } as ItinerarySlotRow;
}

/** Serviço de 8 h com 2 faixas de 4 h; `alocadas` quantas estão cobertas (desde 2026-01-01). */
function servico(id: string, alocadas: 0 | 1 | 2, liveVacancyId: string | null = `v-${id}`): Pick<KanbanServicesRows, 'services' | 'slots'> {
  return {
    services: [{ id, serviceCode: 'AT', liveVacancyId }],
    slots: [faixa(id, `${id}-a`, 1, alocadas >= 1 ? '2026-01-01' : null), faixa(id, `${id}-b`, 3, alocadas >= 2 ? '2026-01-01' : null)],
  };
}

function linhas(...partes: Array<Pick<KanbanServicesRows, 'services' | 'slots'>>): KanbanServicesRows {
  return {
    patientId: PID, country: 'AR',
    services: partes.flatMap((p) => p.services),
    slots: partes.flatMap((p) => p.slots),
  };
}

function montar(opts: {
  subject?: { status: string | null; country: string; montado: boolean } | null;
  rows?: KanbanServicesRows | null;
  move?: jest.Mock;
}) {
  const subjectReader = { readSubjectWith: jest.fn(async () => (opts.subject === undefined ? { status: 'SEARCHING', country: 'AR', montado: true } : opts.subject)) };
  const servicesReader = { readForPatientWith: jest.fn(async () => (opts.rows === undefined ? linhas(servico('s1', 1)) : opts.rows)) };
  const moveStatus = opts.move ?? jest.fn(async (id: string, status: string) => ({ id, status }));
  const assemblyWriter = { insertAssembly: jest.fn(async () => ({ id: 'a1', assembledAt: '2026-09-29T15:00:00Z' })) };
  const derivation = new PatientStatusDerivation({
    subjectReader, servicesReader, moveStatus: moveStatus as never, assemblyWriter,
  });
  return { derivation, subjectReader, servicesReader, moveStatus, assemblyWriter };
}

const client = { query: jest.fn() } as unknown as PoolClient;

describe('PatientStatusDerivation', () => {
  beforeEach(() => { jest.clearAllMocks(); });

  it("paciente não encontrado → 'not_subject'", async () => {
    const { derivation, servicesReader, moveStatus } = montar({ subject: null });
    await expect(derivation.run(client, PID, NOW)).resolves.toBe('not_subject');
    expect(servicesReader.readForPatientWith).not.toHaveBeenCalled();
    expect(moveStatus).not.toHaveBeenCalled();
  });

  it('evaluate (spec 069, pré-visão): devolve a entrada da regra pura SEM mover e, com lock:false, pede a leitura sem lock; sem sujeito → null', async () => {
    const { derivation, subjectReader, moveStatus } = montar({});
    const ev = await derivation.evaluate(client, PID, NOW, { lock: false });
    expect(ev?.subject).toEqual({ status: 'SEARCHING', country: 'AR', montado: true });
    expect(ev?.input).toMatchObject({ status: 'SEARCHING', montado: true, servicos: [{ temVacanteViva: true }] });
    expect(subjectReader.readSubjectWith).toHaveBeenCalledWith(client, PID, false);
    expect(moveStatus).not.toHaveBeenCalled();

    const padrao = await derivation.evaluate(client, PID, NOW);
    expect(padrao).not.toBeNull();
    expect(subjectReader.readSubjectWith).toHaveBeenLastCalledWith(client, PID, true);

    await expect(montar({ subject: null }).derivation.evaluate(client, PID, NOW)).resolves.toBeNull();
  });

  it('evaluate com `simulate` (spec 069, "No vuelve más"): a MESMA conta sobre as faixas transformadas, na data pedida; não mexe no que foi lido nem move', async () => {
    const { derivation, moveStatus } = montar({ rows: linhas(servico('s1', 2)) }); // 8/8 hoje
    const hoje = await derivation.evaluate(client, PID, NOW, { lock: false });
    expect(hoje?.input.servicos).toEqual([{ temVacanteViva: true, cobertas: 8, total: 8 }]);

    const asOfs: string[] = [];
    const simulado = await derivation.evaluate(client, PID, NOW, {
      lock: false,
      simulate: {
        asOf: '2026-11-02',
        transform: (rows) => {
          asOfs.push(rows.patientId);
          return { ...rows, slots: rows.slots.map((r) => (r.id === 's1-a' ? { ...r, validTo: '2026-11-01' } : r)) }; // a faixa a perde a alocação em D
        },
      },
    });
    expect(asOfs).toEqual([PID]);
    expect(simulado?.input.servicos).toEqual([{ temVacanteViva: true, cobertas: 4, total: 8 }]); // só a faixa b segue coberta em 02/11
    expect(moveStatus).not.toHaveBeenCalled();
  });

  it('evaluate sem leitura de serviços (null) usa linhas vazias do próprio paciente — nunca explode, e a simulação roda sobre elas', async () => {
    const { derivation } = montar({ rows: null });
    const ev = await derivation.evaluate(client, PID, NOW, { lock: false, simulate: { asOf: '2026-11-02', transform: (rows) => rows } });
    expect(ev?.input.servicos).toEqual([]);
  });

  it("itinerário não montado e PARCIAL (4/8) → 'unchanged', mover 0×, nenhuma montagem (D429; parcial segue no botão)", async () => {
    const { derivation, moveStatus, assemblyWriter } = montar({ subject: { status: 'SEARCHING', country: 'AR', montado: false } });
    await expect(derivation.run(client, PID, NOW)).resolves.toBe('unchanged');
    expect(moveStatus).not.toHaveBeenCalled();
    expect(assemblyWriter.insertAssembly).not.toHaveBeenCalled();
  });

  it("D1046 — não montado e 100% coberto (8/8) → monta com autor 'system' no MESMO client, ANTES de mover a ACTIVE", async () => {
    const ordem: string[] = [];
    const move = jest.fn(async (id: string, status: string) => { ordem.push('move'); return { id, status }; });
    const { derivation, assemblyWriter } = montar({
      subject: { status: 'SEARCHING', country: 'AR', montado: false }, rows: linhas(servico('s1', 2)), move,
    });
    assemblyWriter.insertAssembly.mockImplementation(async () => { ordem.push('assembly'); return { id: 'a1', assembledAt: 'x' }; });
    await expect(derivation.run(client, PID, NOW)).resolves.toBe('moved');
    expect(ASSEMBLED_BY_SYSTEM).toBe('system');
    expect(assemblyWriter.insertAssembly).toHaveBeenCalledTimes(1);
    expect(assemblyWriter.insertAssembly).toHaveBeenCalledWith(client, PID, 'system');
    expect(move.mock.calls[0].slice(0, 3)).toEqual([PID, 'ACTIVE', { changeSource: 'system' }]);
    expect(ordem).toEqual(['assembly', 'move']);
  });

  it('D1046 — 100% vale para todos os serviços: um cheio + um parcial, sem montagem → nada', async () => {
    const { derivation, moveStatus, assemblyWriter } = montar({
      subject: { status: 'SEARCHING', country: 'AR', montado: false }, rows: linhas(servico('s1', 2), servico('s2', 1)),
    });
    await expect(derivation.run(client, PID, NOW)).resolves.toBe('unchanged');
    expect(assemblyWriter.insertAssembly).not.toHaveBeenCalled();
    expect(moveStatus).not.toHaveBeenCalled();
  });

  it("D1046 — já ACTIVE, 100% coberto e sem montagem → registra a montagem, estado 'unchanged'", async () => {
    const { derivation, moveStatus, assemblyWriter } = montar({
      subject: { status: 'ACTIVE', country: 'AR', montado: false }, rows: linhas(servico('s1', 2)),
    });
    await expect(derivation.run(client, PID, NOW)).resolves.toBe('unchanged');
    expect(assemblyWriter.insertAssembly).toHaveBeenCalledWith(client, PID, 'system');
    expect(moveStatus).not.toHaveBeenCalled();
  });

  it('D1046 — já montado e 100% coberto → nenhuma 2ª montagem', async () => {
    const { derivation, assemblyWriter } = montar({
      subject: { status: 'SEARCHING', country: 'AR', montado: true }, rows: linhas(servico('s1', 2)),
    });
    await expect(derivation.run(client, PID, NOW)).resolves.toBe('moved');
    expect(assemblyWriter.insertAssembly).not.toHaveBeenCalled();
  });

  it("D1046 — evaluate (pré-visão) nunca monta, mesmo 100% coberto sem montagem", async () => {
    const { derivation, assemblyWriter } = montar({
      subject: { status: 'SEARCHING', country: 'AR', montado: false }, rows: linhas(servico('s1', 2)),
    });
    await derivation.evaluate(client, PID, NOW, { lock: false });
    expect(assemblyWriter.insertAssembly).not.toHaveBeenCalled();
  });

  it('SEARCHING + 4/8 → mover(PID, REPLACEMENT, { changeSource: system }, client) — o 4º argumento é o MESMO client', async () => {
    const { derivation, subjectReader, servicesReader, moveStatus } = montar({});
    await expect(derivation.run(client, PID, NOW)).resolves.toBe('moved');
    expect(moveStatus).toHaveBeenCalledTimes(1);
    const args = moveStatus.mock.calls[0];
    expect(args.slice(0, 3)).toEqual([PID, 'REPLACEMENT', { changeSource: 'system' }]);
    expect(args[3]).toBe(client);
    expect((subjectReader.readSubjectWith.mock.calls[0] as unknown[])[0]).toBe(client);
    expect((servicesReader.readForPatientWith.mock.calls[0] as unknown[])[0]).toBe(client);
    expect((servicesReader.readForPatientWith.mock.calls[0] as unknown[])[1]).toBe(PID);
    expect(functions.logger.info).not.toHaveBeenCalled();
  });

  it('usa scheduleHours, não weekly_hours: faixas 40 h, 20 h cobertas, weekly_hours 20 → REPLACEMENT', async () => {
    const longa = (id: string, weekday: number, alocadaDesde: string | null): ItinerarySlotRow => ({
      ...faixa('s1', id, weekday, alocadaDesde), durationMinutes: 1200, endTime: '04:00',
    });
    const rows = linhas({
      services: [{ id: 's1', serviceCode: 'AT', liveVacancyId: 'v-s1' }],
      slots: [longa('s1-a', 1, '2026-01-01'), longa('s1-b', 3, null)],
    });
    const { derivation, moveStatus } = montar({ rows });
    await expect(derivation.run(client, PID, NOW)).resolves.toBe('moved');
    expect(moveStatus.mock.calls[0].slice(0, 2)).toEqual([PID, 'REPLACEMENT']);
  });

  it("ACTIVE coberto (8/8) → 'unchanged', mover 0×", async () => {
    const { derivation, moveStatus } = montar({
      subject: { status: 'ACTIVE', country: 'AR', montado: true }, rows: linhas(servico('s1', 2)),
    });
    await expect(derivation.run(client, PID, NOW)).resolves.toBe('unchanged');
    expect(moveStatus).not.toHaveBeenCalled();
  });

  it('serviço sem vacante viva é ignorado: cheio + vazio-sem-vacante → ACTIVE', async () => {
    const { derivation, moveStatus } = montar({
      subject: { status: 'REPLACEMENT', country: 'AR', montado: true },
      rows: linhas(servico('s1', 2), servico('s2', 0, null)),
    });
    await expect(derivation.run(client, PID, NOW)).resolves.toBe('moved');
    expect(moveStatus.mock.calls[0].slice(0, 2)).toEqual([PID, 'ACTIVE']);
  });

  it("sem serviço ativo (leitor devolve null) → 'unchanged'", async () => {
    const { derivation, moveStatus } = montar({ rows: null });
    await expect(derivation.run(client, PID, NOW)).resolves.toBe('unchanged');
    expect(moveStatus).not.toHaveBeenCalled();
  });

  it('borda 9 — alvo ACTIVE recusado pela completude: fica, e a recusa é registrada sem PII', async () => {
    const move = jest.fn(async () => { throw new PatientStatusNotReadyError('ACTIVE', ['ADDRESS']); });
    const { derivation } = montar({
      subject: { status: 'REPLACEMENT', country: 'AR', montado: true }, rows: linhas(servico('s1', 2)), move,
    });
    await expect(derivation.run(client, PID, NOW)).resolves.toBe('not_ready');
    expect(functions.logger.warn).toHaveBeenCalledTimes(1);
    const [evento, payload] = (functions.logger.warn as jest.Mock).mock.calls[0];
    expect(evento).toBe('patient_status.derivation_not_ready');
    expect(payload).toEqual({ patientId: PID, from: 'REPLACEMENT', to: 'ACTIVE', code: 'PATIENT_STATUS_NOT_READY', missing: ['ADDRESS'] });
    expect(Object.keys(payload).sort()).toEqual(['code', 'from', 'missing', 'patientId', 'to']);
    expect(functions.logger.info).not.toHaveBeenCalled();
  });

  it('borda 9 — alvo SEARCHING recusado por SERVICE_SCHEDULE: fica, mesma trilha', async () => {
    const move = jest.fn(async () => { throw new PatientStatusNotReadyError('SEARCHING', ['SERVICE_SCHEDULE']); });
    const { derivation } = montar({
      subject: { status: 'ACTIVE', country: 'AR', montado: true }, rows: linhas(servico('s1', 0)), move,
    });
    await expect(derivation.run(client, PID, NOW)).resolves.toBe('not_ready');
    expect((functions.logger.warn as jest.Mock).mock.calls[0]).toEqual([
      'patient_status.derivation_not_ready',
      { patientId: PID, from: 'ACTIVE', to: 'SEARCHING', code: 'PATIENT_STATUS_NOT_READY', missing: ['SERVICE_SCHEDULE'] },
    ]);
  });

  it('outro erro (PatientStatusTransitionError) propaga — desfaz a transação do escritor', async () => {
    const erro = new PatientStatusTransitionError('SEARCHING', 'REPLACEMENT');
    const move = jest.fn(async () => { throw erro; });
    const { derivation } = montar({ move });
    await expect(derivation.run(client, PID, NOW)).rejects.toBe(erro);
    expect(functions.logger.warn).not.toHaveBeenCalled();
  });

  it('asOf = operationDateOf(AR, now): 2026-10-06T02:30Z é 2026-10-05 em Buenos Aires — a alocação que começa em 06/10 ainda não cobre', async () => {
    const now = new Date('2026-10-06T02:30:00Z');
    expect(now.toISOString().slice(0, 10)).toBe('2026-10-06'); // sanidade: em UTC já é 06/10
    const rows = linhas({
      services: [{ id: 's1', serviceCode: 'AT', liveVacancyId: 'v-s1' }],
      slots: [faixa('s1', 's1-a', 1, '2026-10-06'), faixa('s1', 's1-b', 3, null)],
    });
    const { derivation, moveStatus } = montar({ subject: { status: 'REPLACEMENT', country: 'AR', montado: true }, rows });
    // asOf 2026-10-05 → a alocação não é vigente → 0/8 → SEARCHING (com asOf UTC seria 4/8 → REPLACEMENT = unchanged)
    await expect(derivation.run(client, PID, now)).resolves.toBe('moved');
    expect(moveStatus.mock.calls[0].slice(0, 2)).toEqual([PID, 'SEARCHING']);
  });

  it('construção sem deps: os leitores e o mover padrão existem (nenhuma query no construtor)', () => {
    expect(() => new PatientStatusDerivation()).not.toThrow();
  });
});
