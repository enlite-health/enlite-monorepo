/**
 * VacancyTalentumPauseService (spec 120): sem Talentum. Só limpa o marcador legado talentum_pause_state.
 */
import { VacancyTalentumPauseService } from '../VacancyTalentumPauseService';

function setup() {
  const db = { query: jest.fn(async () => ({ rows: [] })) };
  return { svc: new VacancyTalentumPauseService(db as never), db };
}

describe('VacancyTalentumPauseService', () => {
  it.each(['pause', 'resume'] as const)('%s: limpa o marcador (NULL) e devolve state null/attempted false', async (op) => {
    const { svc, db } = setup();
    const out = await svc[op](['v1', 'v2']);
    expect(db.query).toHaveBeenCalledTimes(1);
    const [sql, params] = db.query.mock.calls[0] as unknown as [string, unknown[]];
    expect(sql).toMatch(/SET talentum_pause_state = NULL WHERE id = ANY/);
    expect(params).toEqual([['v1', 'v2']]);
    expect(out).toEqual([
      { vacancyId: 'v1', state: null, attempted: false },
      { vacancyId: 'v2', state: null, attempted: false },
    ]);
  });

  it('lista vazia: não toca o banco', async () => {
    const { svc, db } = setup();
    expect(await svc.pause([])).toEqual([]);
    expect(db.query).not.toHaveBeenCalled();
  });
});
