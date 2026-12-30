import { randomUUID } from 'crypto';
import { patientRefOf } from '@modules/case/domain/patientRef';
import { CaseLabelCountryScopeError, ReadCaseLabelsUseCase } from '../ReadCaseLabelsUseCase';

const [asked, numberless, notAsked] = [randomUUID(), randomUUID(), randomUUID()];
const rows = [{ patientId: asked, caseNumber: 41 }, { patientId: numberless, caseNumber: null }, { patientId: notAsked, caseNumber: 43 }];

function build(countries: string[]) {
  const reader = { listCaseNumbers: jest.fn().mockResolvedValue(rows) };
  const countriesOf = jest.fn().mockResolvedValue(countries);
  return { reader, countriesOf, useCase: new ReadCaseLabelsUseCase(reader, countriesOf) };
}

describe('ReadCaseLabelsUseCase', () => {
  it('returns only the asked references, without the patient id, within the countries of the actor', async () => {
    const { useCase, reader, countriesOf } = build(['AR']);
    const refs = [patientRefOf(asked).toUpperCase(), patientRefOf(numberless), randomUUID()];
    const labels = await useCase.execute({ actorUid: 'uid-1', refs });
    expect(labels).toEqual([{ ref: patientRefOf(asked), caseNumber: 41 }, { ref: patientRefOf(numberless), caseNumber: null }]);
    expect(countriesOf).toHaveBeenCalledWith('uid-1');
    expect(reader.listCaseNumbers).toHaveBeenCalledWith(['AR']);
    expect(JSON.stringify(labels)).not.toContain(asked);
  });

  it('refuses an actor with no country, without reading any patient', async () => {
    const { useCase, reader } = build([]);
    await expect(useCase.execute({ actorUid: 'uid-1', refs: [patientRefOf(asked)] })).rejects.toBeInstanceOf(CaseLabelCountryScopeError);
    expect(reader.listCaseNumbers).not.toHaveBeenCalled();
  });
});
