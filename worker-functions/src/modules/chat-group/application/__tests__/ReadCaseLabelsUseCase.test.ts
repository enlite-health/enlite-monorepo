import { randomUUID } from 'crypto';
import { patientRefOf } from '@modules/case/domain/patientRef';
import { CaseLabelChatUnavailableError, CaseLabelCountryScopeError, ReadCaseLabelsUseCase } from '../ReadCaseLabelsUseCase';

const [asked, numberless, notAsked] = [randomUUID(), randomUUID(), randomUUID()];
const rows = [
  { patientId: asked, caseNumber: 41, firstName: 'Canario', lastName: 'Prueba' },
  { patientId: numberless, caseNumber: null, firstName: null, lastName: null },
  { patientId: notAsked, caseNumber: 43, firstName: 'Otro', lastName: 'Prueba' },
];

/** By default the actor takes part in the conversations of every seeded patient, so the other rules are what is seen. */
function build(countries: string[], mine: string[] = rows.map((r) => patientRefOf(r.patientId))) {
  const reader = { listCaseNumbers: jest.fn().mockResolvedValue(rows) };
  const countriesOf = jest.fn().mockResolvedValue(countries);
  const persons = { findPersonId: jest.fn().mockResolvedValue('person-1') };
  const chat = { listRefsOfPerson: jest.fn().mockResolvedValue(mine) };
  return { reader, countriesOf, persons, chat, useCase: new ReadCaseLabelsUseCase(reader, countriesOf, persons, chat) };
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

  it('answers only the cases of the conversations of the person behind the login', async () => {
    const { useCase, persons, chat } = build(['AR'], [patientRefOf(asked).toUpperCase()]);
    const labels = await useCase.execute({ actorUid: 'uid-1', refs: [patientRefOf(asked), patientRefOf(notAsked)] });
    expect(labels.map((l) => l.ref)).toEqual([patientRefOf(asked)]);
    expect(persons.findPersonId).toHaveBeenCalledWith('uid-1');
    expect(chat.listRefsOfPerson).toHaveBeenCalledWith('person-1');
  });

  it('reads no patient when none of the asked cases is of the actor', async () => {
    const { useCase, reader } = build(['AR'], [patientRefOf(asked)]);
    await expect(useCase.execute({ actorUid: 'uid-1', refs: [patientRefOf(notAsked)] })).resolves.toEqual([]);
    expect(reader.listCaseNumbers).not.toHaveBeenCalled();
  });

  it('a login with no person takes part in nothing: chat-service is not asked', async () => {
    const { useCase, reader, persons, chat } = build(['AR']);
    persons.findPersonId.mockResolvedValue(null);
    await expect(useCase.execute({ actorUid: 'uid-1', refs: [patientRefOf(asked)] })).resolves.toEqual([]);
    expect(chat.listRefsOfPerson).not.toHaveBeenCalled();
    expect(reader.listCaseNumbers).not.toHaveBeenCalled();
  });

  it('chat-service failing refuses the read, keeps the cause and reads no patient', async () => {
    const { useCase, reader, chat } = build(['AR']);
    const cause = new Error('chat-service GET person conversations: timeout');
    chat.listRefsOfPerson.mockRejectedValue(cause);
    const refused = await useCase.execute({ actorUid: 'uid-1', refs: [patientRefOf(asked)] }).catch((e) => e);
    expect(refused).toBeInstanceOf(CaseLabelChatUnavailableError);
    expect(refused.cause).toBe(cause);
    expect(reader.listCaseNumbers).not.toHaveBeenCalled();
  });
});
