import { randomUUID } from 'crypto';
import { patientRefOf } from '@modules/case/domain/patientRef';
import { ReadConversationRosterUseCase, RosterConversationNotFoundError, RosterNotParticipantError, RosterRefMismatchError } from '../ReadConversationRosterUseCase';
import type { ListedParticipant, ShiftAllocation } from '../ports/ChatGroupPorts';

const patientId = randomUUID();
const [actor, provider, neverEntered, both] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
const ALL = ['patient:read', 'patient_services:read', 'worker_contact:read'];

const listed: ListedParticipant[] = [
  { personId: actor, role: 'staff', account: 'usrActor' },
  { personId: provider, role: 'member', account: 'usrProvider' },
  { personId: neverEntered, role: 'member', account: null },
  { personId: both, role: 'staff', account: 'usrBoth' },
  { personId: 'luz', role: 'member', account: 'usrLuz' },
];

const worker = (personId: string, workerId: string, first: string) =>
  ({ personId, workerId, uid: `uid-${workerId}`, firstNameEncrypted: first, lastNameEncrypted: 'Prueba' });

const slot = (uid: string, weekday: number, start: string, end: string, over: Partial<ShiftAllocation> = {}): ShiftAllocation =>
  ({ uid, weekday, start, end, status: 'ACTIVE', validTo: null, country: 'AR', ...over });

function build(countries: string[] = ['AR'], actorPerson: string | null = actor) {
  const reader = {
    findPersonId: jest.fn().mockResolvedValue(actorPerson),
    readStaffNames: jest.fn().mockResolvedValue([
      { personId: actor, displayName: 'Coordina Prueba' },
      { personId: both, displayName: 'Doble Staff' },
    ]),
    readProviders: jest.fn().mockResolvedValue([worker(provider, 'w1', 'Canario'), worker(neverEntered, 'w2', 'Nunca'), worker(both, 'w3', 'Doble Prestador')]),
    readShiftAllocations: jest.fn().mockResolvedValue([
      slot('uid-w1', 3, '08:00', '16:00'),
      slot('uid-w1', 1, '08:00', '16:00'),
      slot('uid-w1', 5, '18:00', '20:00'),
      slot('uid-w1', 2, '08:00', '16:00', { status: 'ENDED' }),
      slot('uid-w1', 4, '08:00', '16:00', { validTo: '2026-12-29' }),
    ]),
  };
  const patients = { listCaseNumbers: jest.fn().mockResolvedValue([{ patientId, caseNumber: 41, firstName: 'Paciente', lastName: 'Prueba' }]) };
  const chat = {
    readLink: jest.fn().mockResolvedValue({ externalRef: patientRefOf(patientId) }),
    listParticipants: jest.fn().mockResolvedValue(listed),
  };
  const kms = { decrypt: jest.fn(async (value: string) => value) };
  const onContactNamed = jest.fn();
  const useCase = new ReadConversationRosterUseCase(reader, patients, chat, async () => countries, kms, () => new Date('2026-12-30T15:00:00Z'));
  const run = (cells: string[] | null, ref = patientRefOf(patientId)) =>
    useCase.execute({ actorUid: 'uid-actor', cells, conversationId: 'c1', ref, onContactNamed });
  return { reader, patients, chat, kms, onContactNamed, run };
}

describe('ReadConversationRosterUseCase', () => {
  it('names every active participant, including who never entered, with the shifts of the itinerary', async () => {
    const { run, onContactNamed } = build();

    await expect(run(ALL)).resolves.toEqual({
      patientId,
      participants: [
        { account: 'usrActor', role: 'staff', name: 'Coordina Prueba', redacted: false, shifts: [] },
        {
          account: 'usrProvider', role: 'member', name: 'Canario Prueba', redacted: false,
          shifts: [{ weekdays: [1, 3], start: '08:00', end: '16:00' }, { weekdays: [5], start: '18:00', end: '20:00' }],
        },
        { account: null, role: 'member', name: 'Nunca Prueba', redacted: false, shifts: [] },
        // staff AND provider: the role in the chat picks the source.
        { account: 'usrBoth', role: 'staff', name: 'Doble Staff', redacted: false, shifts: [] },
        { account: 'usrLuz', role: 'bot', name: 'Luz', redacted: false, shifts: [] },
      ],
    });
    expect(onContactNamed).toHaveBeenCalledWith(['w1', 'w2']);
  });

  it("never treats 'luz' as a person", async () => {
    const { run, reader } = build();
    await run(ALL);
    expect(reader.readStaffNames).toHaveBeenCalledWith([actor, both]);
    expect(reader.readProviders).toHaveBeenCalledWith([provider, neverEntered]);
  });

  it('without worker_contact:read redacts providers, never calls the KMS and names nobody in the contact trail', async () => {
    const { run, kms, onContactNamed } = build();

    const { participants } = await run(['patient:read', 'patient_services:read']);

    expect(participants.filter((p) => p.role === 'member').map((p) => [p.name, p.redacted])).toEqual([[null, true], [null, true]]);
    expect(participants[1].shifts).toHaveLength(2);
    expect(participants[0]).toMatchObject({ name: 'Coordina Prueba', redacted: false });
    expect(kms.decrypt).not.toHaveBeenCalled();
    expect(onContactNamed).toHaveBeenCalledWith([]);
  });

  it('without patient:read gives no patient id, and without patient_services:read reads no shift', async () => {
    const { run, reader } = build();

    const roster = await run([]);

    expect(roster.patientId).toBeNull();
    expect(roster.participants.every((p) => p.shifts.length === 0)).toBe(true);
    expect(reader.readShiftAllocations).not.toHaveBeenCalled();
  });

  it('lets cells = null (engine did not decide) through', async () => {
    const { run } = build();
    const roster = await run(null);
    expect(roster.patientId).toBe(patientId);
    expect(roster.participants[1]).toMatchObject({ name: 'Canario Prueba', redacted: false });
  });

  it.each([
    ['of a country the actor does not have', [], patientRefOf(patientId)],
    ['that does not exist', ['AR'], randomUUID()],
  ])('gives no patient id and no shift for a patient %s', async (_label, countries, ref) => {
    const { run, reader, patients, chat } = build(countries);
    chat.readLink.mockResolvedValue({ externalRef: ref });

    const roster = await run(ALL, ref);

    expect(roster.patientId).toBeNull();
    expect(roster.participants[1].shifts).toEqual([]);
    expect(reader.readShiftAllocations).not.toHaveBeenCalled();
    if (countries.length === 0) expect(patients.listCaseNumbers).not.toHaveBeenCalled();
  });

  it.each([
    ['who is not a participant', randomUUID()],
    ['with no login identity', null],
  ])('refuses an actor %s, reading nothing else', async (_label, actorPerson) => {
    const { run, reader, patients, kms, onContactNamed } = build(['AR'], actorPerson);

    await expect(run(ALL)).rejects.toBeInstanceOf(RosterNotParticipantError);

    for (const read of [reader.readStaffNames, reader.readProviders, reader.readShiftAllocations, patients.listCaseNumbers, kms.decrypt, onContactNamed]) {
      expect(read).not.toHaveBeenCalled();
    }
  });

  it.each([
    ['linked to another record', { externalRef: randomUUID() }, RosterRefMismatchError],
    ['with no external link', { externalRef: null }, RosterRefMismatchError],
    ['that does not exist', null, RosterConversationNotFoundError],
  ])('refuses a conversation %s before reading participants, patient or name', async (_label, link, refusal) => {
    const { run, reader, patients, chat, kms, onContactNamed } = build();
    chat.readLink.mockResolvedValue(link);

    await expect(run(ALL)).rejects.toBeInstanceOf(refusal);

    expect(chat.readLink).toHaveBeenCalledWith('c1');
    const reads = [chat.listParticipants, patients.listCaseNumbers, kms.decrypt, onContactNamed, ...Object.values(reader)];
    for (const read of reads) expect(read).not.toHaveBeenCalled();
  });

  it('accepts the reference of the conversation in either letter case', async () => {
    const { run } = build();
    await expect(run(ALL, patientRefOf(patientId).toUpperCase())).resolves.toMatchObject({ patientId });
  });
});
