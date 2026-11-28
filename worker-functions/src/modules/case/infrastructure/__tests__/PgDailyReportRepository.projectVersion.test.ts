/** Molde do informe lê o PTI pelas duas formas: lista plana (antigo) e `diagnosis_plans` (por CID, migration 586). */
import { PgDailyReportRepository } from '../PgDailyReportRepository';

jest.mock('@shared/database/actorContext', () => ({
  withActorContext: (_pool: unknown, work: (c: unknown) => Promise<unknown>) => work(mockClient),
}));

const mockClient = { query: jest.fn() };

const obj = (id: string) => ({ id, label: `L-${id}`, description: null });
const act = (id: string) => ({ ...obj(id), suggestedFrequency: null });
const row = (over: Record<string, unknown>) => ({
  id: 'v1', contracted_service_id: 's1', start_date: '2026-11-01', end_date: '2026-11-30',
  created_at: new Date('2026-11-01T00:00:00Z'), annulled_at: null,
  specific_objectives: [], activities: [], diagnosis_plans: null, ...over,
});

async function versionOf(r: unknown) {
  mockClient.query.mockResolvedValueOnce({ rows: [r] });
  return new PgDailyReportRepository({} as never).run((tx) => tx.projectVersionById('v1'));
}

describe('PgDailyReportRepository — molde por formato do PTI', () => {
  beforeEach(() => mockClient.query.mockReset());

  it('lê diagnosis_plans na consulta', async () => {
    await versionOf(row({}));
    expect(mockClient.query.mock.calls[0][0]).toMatch(/diagnosis_plans/);
  });

  it('formato por CID (listas planas []): objetivos e atividades vêm dos planos', async () => {
    const v = await versionOf(row({
      diagnosis_plans: [{ diagnosisUri: 'u1', categoryCode: 'c', objectives: [obj('o1'), obj('o2')], activities: [act('a1')] }],
    }));
    expect(v?.objectiveIds).toEqual(['o1', 'o2']);
    expect(v?.activityIds).toEqual(['a1']);
  });

  it('D834-B: objetivo e atividade repetidos em 2 CIDs entram 1×, na ordem da primeira aparição', async () => {
    const v = await versionOf(row({
      diagnosis_plans: [
        { diagnosisUri: 'u1', categoryCode: 'c', objectives: [obj('o1'), obj('o2')], activities: [act('a1')] },
        { diagnosisUri: 'u2', categoryCode: 'c', objectives: [obj('o3'), obj('o1')], activities: [act('a2'), act('a1')] },
      ],
    }));
    expect(v?.objectiveIds).toEqual(['o1', 'o2', 'o3']);
    expect(v?.activityIds).toEqual(['a1', 'a2']);
  });

  it('formato antigo (diagnosis_plans nulo): segue pelas listas planas gravadas', async () => {
    const v = await versionOf(row({ specific_objectives: [obj('o9'), obj('o9')], activities: [act('a9')] }));
    expect(v?.objectiveIds).toEqual(['o9']);
    expect(v?.activityIds).toEqual(['a9']);
  });
});
