import { randomUUID } from 'crypto';
import { patientRefOf } from '@modules/case/domain/patientRef';
import { CaseLabelCountryScopeError, ReadCaseLabelsUseCase } from '../ReadCaseLabelsUseCase';

const [asked, numberless, notAsked] = [randomUUID(), randomUUID(), randomUUID()];
const rows = [
  { patientId: asked, caseNumber: 41, firstName: 'Canario', lastName: 'Prueba' },
  { patientId: numberless, caseNumber: null, firstName: null, lastName: null },
  { patientId: notAsked, caseNumber: 43, firstName: 'Otro', lastName: 'Prueba' },
];

function build(countries: string[]) {
  const reader = { listCaseNumbers: jest.fn().mockResolvedValue(rows) };
  const countriesOf = jest.fn().mockResolvedValue(countries);
  return { reader, countriesOf, useCase: new ReadCaseLabelsUseCase(reader, countriesOf) };
}

describe('ReadCaseLabelsUseCase', () => {
  it('returns only the asked references, without the patient id, within the countries of the actor', async () => {
    const { useCase, reader, countriesOf } = build(['AR']);
    const refs = [patientRefOf(asked).toUpperCase(), patientRefOf(numberless), randomUUID()];
    const labels = await useCase.execute({ actorUid: 'uid-1', refs, cells: ['patient_identity:read'] });
    expect(labels).toEqual([
      { ref: patientRefOf(asked), caseNumber: 41, patientName: 'Canario Prueba', patientNameRedacted: false },
      // No name in the record is not a redaction.
      { ref: patientRefOf(numberless), caseNumber: null, patientName: null, patientNameRedacted: false },
    ]);
    expect(countriesOf).toHaveBeenCalledWith('uid-1');
    expect(reader.listCaseNumbers).toHaveBeenCalledWith(['AR']);
    expect(JSON.stringify(labels)).not.toContain(asked);
  });

  it.each([
    ['without patient_identity:read', ['patient:read']],
    ['when the caller declares no cells', undefined],
  ])('redacts the patient name %s', async (_label, cells) => {
    const { useCase } = build(['AR']);
    const labels = await useCase.execute({ actorUid: 'uid-1', refs: [patientRefOf(asked)], cells });
    expect(labels).toEqual([{ ref: patientRefOf(asked), caseNumber: 41, patientName: null, patientNameRedacted: true }]);
  });

  it('lets cells = null (engine did not decide) through', async () => {
    const { useCase } = build(['AR']);
    const [label] = await useCase.execute({ actorUid: 'uid-1', refs: [patientRefOf(asked)], cells: null });
    expect(label).toMatchObject({ patientName: 'Canario Prueba', patientNameRedacted: false });
  });

  it('refuses an actor with no country, without reading any patient', async () => {
    const { useCase, reader } = build([]);
    await expect(useCase.execute({ actorUid: 'uid-1', refs: [patientRefOf(asked)] })).rejects.toBeInstanceOf(CaseLabelCountryScopeError);
    expect(reader.listCaseNumbers).not.toHaveBeenCalled();
  });
});
