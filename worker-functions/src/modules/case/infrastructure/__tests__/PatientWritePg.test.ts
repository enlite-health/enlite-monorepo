import { patientWrite } from '../PatientWritePg';

/** Executor falso: o adaptador não tem pool próprio — tudo tem que passar por ele (DF-9, a transação é do chamador). */
function fakeEx(rows: unknown[] = [], rowCount: number | null = 1) {
  const query = jest.fn().mockResolvedValue({ rows, rowCount });
  return { query, ex: { query } };
}

describe('PatientWritePg (T301) — escreve só no executor recebido', () => {
  it('applyVacancyCreatePatientOverrides: UPDATE + 1 auditoria por campo, todos no MESMO executor', async () => {
    const { query, ex } = fakeEx();
    await patientWrite.applyVacancyCreatePatientOverrides(
      { id: 'p1', diagnosis: 'a', dependency_level: 'b' },
      { pathology_types: 'x', dependency_level: 'y' },
      ex,
    );
    expect(query).toHaveBeenCalledTimes(3);
    expect(query.mock.calls[0][0]).toMatch(/UPDATE patients SET diagnosis = \$2, dependency_level = \$3, updated_at = NOW\(\) WHERE id = \$1/);
    expect(query.mock.calls[0][1]).toEqual(['p1', 'x', 'y']);
    expect(query.mock.calls[1][0]).toMatch(/INSERT INTO patient_field_overrides_audit/);
    expect(query.mock.calls[1][1]).toEqual(['p1', 'diagnosis', 'a', 'x']);
    expect(query.mock.calls[2][1]).toEqual(['p1', 'dependency_level', 'b', 'y']);
  });

  it('applyVacancyCreatePatientOverrides: sem campo a gravar não escreve nada', async () => {
    const { query, ex } = fakeEx();
    await patientWrite.applyVacancyCreatePatientOverrides({ id: 'p1', diagnosis: null, dependency_level: null }, {}, ex);
    expect(query).not.toHaveBeenCalled();
  });

  it('releaseWithoutEvent: false quando nenhuma linha foi compensada (rowCount 0)', async () => {
    const { ex } = fakeEx([], 0);
    await expect(patientWrite.admissionAppointments.releaseWithoutEvent('a1', ex)).resolves.toBe(false);
    const hit = fakeEx([], 1);
    await expect(patientWrite.admissionAppointments.releaseWithoutEvent('a1', hit.ex)).resolves.toBe(true);
  });

  it('cancelBooked: devolve a linha reivindicada ou null', async () => {
    const row = { country: 'AR', calendar_event_id: null, reminder_task_name: null };
    await expect(
      patientWrite.admissionAppointments.cancelBooked({ appointmentId: 'a', patientId: 'p', actorUid: 'u' }, fakeEx([row]).ex),
    ).resolves.toEqual(row);
    await expect(
      patientWrite.admissionAppointments.cancelBooked({ appointmentId: 'a', patientId: 'p', actorUid: 'u' }, fakeEx([]).ex),
    ).resolves.toBeNull();
  });

  it('releasePaidRehearsal: kind fora do formato nunca vira SQL', async () => {
    const { query, ex } = fakeEx();
    await expect(
      patientWrite.admissionEvents.releasePaidRehearsal(
        { appointmentId: 'a', kind: "x'; DROP TABLE t; --", refJson: '{}', traceId: null, nowISO: 'n' },
        ex,
      ),
    ).rejects.toThrow('kind inválido');
    expect(query).not.toHaveBeenCalled();
  });

  it('recordSourceLabelRejection: unreadable não grava rótulo (raw_label NULL, índice parcial)', async () => {
    const { query, ex } = fakeEx();
    await patientWrite.recordSourceLabelRejection(
      { patientId: 'p', fieldName: 'f', rawLabel: null, reason: 'unreadable', source: 'clickup' },
      ex,
    );
    expect(query.mock.calls[0][0]).toMatch(/NULL, 'unreadable'/);
    expect(query.mock.calls[0][0]).toMatch(/WHERE raw_label IS NULL DO UPDATE/);
    expect(query.mock.calls[0][1]).toEqual(['p', 'f', 'clickup']);
  });

  it('tactiq.degrade: true só quando a linha mudou (rowCount > 0)', async () => {
    await expect(patientWrite.tactiq.degrade('e@x', 'broken', 'o', new Date(), fakeEx([], 1).ex)).resolves.toBe(true);
    await expect(patientWrite.tactiq.degrade('e@x', 'broken', 'o', new Date(), fakeEx([], 0).ex)).resolves.toBe(false);
  });
});
