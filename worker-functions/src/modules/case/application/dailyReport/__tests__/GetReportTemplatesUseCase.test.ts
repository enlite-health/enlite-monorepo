import { GetReportTemplatesUseCase, InvalidTemplateWindowError } from '../GetReportTemplatesUseCase';
import { AccountInactiveError } from '../../GetWorkerItineraryUseCase';
import { omItemKey } from '../../../domain/DailyReport';
import { act, facts, fakePort, fakeState, guard, version, OTHER_SERVICE, SERVICE } from './fakeDailyReport';

const ARGS = { uid: 'uid-1', from: '2026-11-15', to: '2026-11-20', today: '2026-11-17' };

describe('GetReportTemplatesUseCase — molde por guarda (DC-2, DC-4, L3)', () => {
  it('guarda com PTI vigente: objetivos com pergunta (sem OM, sem legado), atividades (sem escala vira SN, sem OM) e prazo = fim + 24 h', async () => {
    const s = fakeState({ versions: [version('v1', { objectiveIds: ['o-aut', 'o-sn', 'o-legado', 'o-om'], activityIds: ['a-sn', 'a-legado', 'a-om'] })] });
    const { items } = await new GetReportTemplatesUseCase(fakePort(s)).execute(ARGS);
    expect(items).toHaveLength(1);
    expect(items[0].occurrenceId).toBe('occ-1');
    expect(items[0].ptiVersionId).toBe('v1');
    expect(items[0].dueAt).toBe('2026-11-17T15:00:00.000Z');
    expect(items[0].objectives.map((o) => [o.id, o.scaleCode])).toEqual([['o-aut', 'AUT'], ['o-sn', 'SN']]);
    expect(items[0].activities.map((a) => [a.id, a.scaleCode])).toEqual([['a-sn', 'SN'], ['a-legado', 'SN']]);
  });

  it('OM (DC-9): item OM SEM lista não vem; COM lista vem com `options` por position; os rótulos são decifrados DEPOIS da transação (openOmLabels) e o item de botões não carrega options', async () => {
    const s = fakeState({ versions: [version('v1', { objectiveIds: ['o-sn', 'o-om'], activityIds: ['a-sn', 'a-om'] })] });
    const semLista = await new GetReportTemplatesUseCase(fakePort(s)).execute(ARGS);
    expect(semLista.items[0].objectives.map((o) => o.id)).toEqual(['o-sn']);
    expect(semLista.items[0].activities.map((a) => a.id)).toEqual(['a-sn']);
    s.omOptions.set('v1', new Map([[omItemKey('objective', 'o-om'), [{ id: 'p2', position: 2, label: 'Señal de prueba B' }, { id: 'p1', position: 1, label: 'Señal de prueba A' }]]]));
    const { items } = await new GetReportTemplatesUseCase(fakePort(s)).execute(ARGS);
    expect(items[0].objectives.map((o) => [o.id, o.scaleCode])).toEqual([['o-sn', 'SN'], ['o-om', 'OM']]);
    expect(items[0].objectives[1].options?.map((o) => [o.id, o.label])).toEqual([['p1', 'Señal de prueba A'], ['p2', 'Señal de prueba B']]);
    expect(items[0].activities.map((a) => a.id)).toEqual(['a-sn']); // a lista é de OUTRO item: a atividade OM segue de fora
    expect('options' in items[0].objectives[0]).toBe(false);
    expect(s.omReads.at(-1)).toEqual({ ptiVersionId: 'v1' });
    expect(s.labelsOpened).toBeGreaterThan(0);
  });

  it('DC-4: sem PTI vigente para o serviço da guarda → ptiVersionId null e listas vazias (só relatório); PTI de OUTRO serviço não vale', async () => {
    const s = fakeState({ versions: [version('v-outro', { contractedServiceId: OTHER_SERVICE })] });
    const { items } = await new GetReportTemplatesUseCase(fakePort(s)).execute(ARGS);
    expect(items[0]).toMatchObject({ ptiVersionId: null, objectives: [], activities: [] });
  });

  it('só as guardas dentro de [from, to]; o PTI é lido uma vez por serviço (2 guardas, 1 leitura)', async () => {
    let reads = 0;
    const s = fakeState({
      guards: [guard({ occurrenceId: 'a', onDate: '2026-11-16' }), guard({ occurrenceId: 'b', onDate: '2026-11-18' }), guard({ occurrenceId: 'fora', onDate: '2026-11-30' })],
    });
    const port = fakePort(s);
    const original = port.run.bind(port);
    const counting: typeof port = { ...port, run: (work) => original((tx) => work({ ...tx, projectVersionsOfService: async (id) => { reads += 1; return tx.projectVersionsOfService(id); } })) };
    const { items } = await new GetReportTemplatesUseCase(counting).execute(ARGS);
    expect(items.map((i) => i.occurrenceId)).toEqual(['a', 'b']);
    expect(reads).toBe(1);
  });

  it('janela inválida (from > to, ou mais de 9 dias) → InvalidTemplateWindowError; exatamente 9 dias passa', async () => {
    const uc = new GetReportTemplatesUseCase(fakePort(fakeState()));
    await expect(uc.execute({ ...ARGS, from: '2026-11-20', to: '2026-11-15' })).rejects.toBeInstanceOf(InvalidTemplateWindowError);
    await expect(uc.execute({ ...ARGS, from: '2026-11-10', to: '2026-11-19' })).rejects.toBeInstanceOf(InvalidTemplateWindowError);
    await expect(uc.execute({ ...ARGS, from: '2026-11-10', to: '2026-11-18' })).resolves.toHaveProperty('items');
  });

  it('conta inexistente/DISABLED → AccountInactiveError', async () => {
    await expect(new GetReportTemplatesUseCase(fakePort(fakeState({ worker: null }))).execute(ARGS)).rejects.toBeInstanceOf(AccountInactiveError);
  });
});

describe('GetReportTemplatesUseCase — what the patient plan adds (spec 133 B4)', () => {
  const run = (s: ReturnType<typeof fakeState>) => new GetReportTemplatesUseCase(fakePort(s)).execute(ARGS);

  it('OM activity without a list goes to unaskedActivities (id, title and frequency only), never to activities', async () => {
    const s = fakeState({
      versions: [version('v1', { activityIds: ['a-sn', 'a-om', 'a-om-2'] })],
      activities: [act('a-sn', 'SN'), act('a-om', 'OM'), { ...act('a-om-2', 'OM'), frequency: null }],
    });
    const { items } = await run(s);
    expect(items[0].activities.map((a) => a.id)).toEqual(['a-sn']);
    expect(items[0].unaskedActivities).toEqual([
      { id: 'a-om', title: 'título a-om', frequency: 'Diaria' },
      { id: 'a-om-2', title: 'título a-om-2', frequency: null },
    ]);
  });

  it('OM activity with a list stays in activities', async () => {
    const s = fakeState({ versions: [version('v1', { activityIds: ['a-om'] })] });
    s.omOptions.set('v1', new Map([[omItemKey('activity', 'a-om'), [{ id: 'p1', position: 1, label: 'Señal de prueba A' }]]]));
    const { items } = await run(s);
    expect(items[0].activities.map((a) => a.id)).toEqual(['a-om']);
    expect(items[0].unaskedActivities).toEqual([]);
  });

  it.each([
    ['no project', []],
    ['annulled', [version('v1', { annulledAt: '2026-10-01T00:00:00.000Z' })]],
    ['expired', [version('v1', { endDate: '2026-11-15' })]],
  ])('%s: both activity lists empty, service facts present, patient left out of the trail', async (_name, versions) => {
    const { items, planPatientIds } = await run(fakeState({ versions }));
    expect(items[0]).toMatchObject({
      ptiVersionId: null, activities: [], unaskedActivities: [], serviceCode: 'AT', requiredProfessions: ['AT'], ageRange: { min: 70, max: 79 },
    });
    expect(planPatientIds).toEqual([]);
  });

  it('project without activities keeps its version; a project that starts later covers only the shift inside it', async () => {
    const s = fakeState({
      guards: [guard({ occurrenceId: 'before', onDate: '2026-11-17' }), guard({ occurrenceId: 'inside', onDate: '2026-11-19' })],
      versions: [version('v1', { startDate: '2026-11-18', objectiveIds: [], activityIds: [] })],
    });
    const { items } = await run(s);
    expect(items.map((i) => [i.occurrenceId, i.ptiVersionId])).toEqual([['before', null], ['inside', 'v1']]);
    expect(items[1]).toMatchObject({ activities: [], unaskedActivities: [] });
  });

  it('two services of one patient: each shift carries its own facts, and the patient is reported once', async () => {
    const s = fakeState({
      guards: [guard({ occurrenceId: 'a' }), guard({ occurrenceId: 'b', serviceId: OTHER_SERVICE })],
      versions: [version('v1'), version('v2', { contractedServiceId: OTHER_SERVICE })],
      services: new Map([[SERVICE, facts()], [OTHER_SERVICE, facts({ serviceCode: 'CAREGIVER', requiredProfessions: null, birthDate: null })]]),
    });
    const { items, planPatientIds } = await run(s);
    expect(items.map((i) => [i.serviceCode, i.requiredProfessions, i.ageRange])).toEqual([
      ['AT', ['AT'], { min: 70, max: 79 }],
      ['CAREGIVER', null, null],
    ]);
    expect(planPatientIds).toEqual(['pat-1']);
  });
});
