import { patientRefOf } from '@modules/case/domain/patientRef';
import type { ItineraryAllocation, ParticipantRole } from '../../domain/chatGroupRules';
import type { ChatGroupPatient, ChatGroupReaderPort, ChatOrdersPort } from '../ports/ChatGroupPorts';
import { SyncPatientChatGroupUseCase } from '../SyncPatientChatGroupUseCase';

const PATIENT = '11111111-1111-4111-8111-111111111111';
const NOW = new Date('2026-12-29T15:00:00Z'); // 2026-12-29 in Argentina

/** In-memory chat-service: keeps what was ordered, so a second run sees the result of the first. */
class FakeChat implements ChatOrdersPort {
  readonly orders: string[] = [];
  readonly members = new Map<string, ParticipantRole>();
  private exists = false;

  async createCaseGroup(externalRef: string) {
    this.orders.push(`create ${externalRef}`);
    const alreadyExisted = this.exists;
    this.exists = true;
    return { conversationId: 'c1', alreadyExisted };
  }
  async reopen() { this.orders.push('reopen'); }
  async close() { this.orders.push('close'); }
  async listParticipants() { return [...this.members].map(([personId, role]) => ({ personId, role, account: null })); }
  async addParticipant(_: string, personId: string, role: ParticipantRole) {
    this.orders.push(`put ${personId} ${role}`);
    this.members.set(personId, role);
  }
  async removeParticipant(_: string, personId: string) {
    this.orders.push(`delete ${personId}`);
    this.members.delete(personId);
  }
}

interface World {
  patient?: ChatGroupPatient | null;
  history?: string[];
  allocations?: ItineraryAllocation[];
  staff?: string[];
  withoutLogin?: string[];
}

function setup(world: World = {}) {
  const chat = new FakeChat();
  const reader: ChatGroupReaderPort = {
    findPatient: async () => (world.patient === undefined ? { status: 'ACTIVE', country: 'AR' } : world.patient),
    readStatusHistory: async () => world.history ?? [],
    readAllocations: async () => world.allocations ?? [],
    readStaffUids: async () => world.staff ?? [],
    findPersonId: async (uid) => (world.withoutLogin?.includes(uid) ? null : `person-${uid}`),
  };
  const useCase = new SyncPatientChatGroupUseCase(reader, chat, () => NOW);
  return { chat, world, run: () => useCase.execute(PATIENT) };
}

const allocation = (uid: string, validTo: string | null = null, status = 'ACTIVE'): ItineraryAllocation => ({ uid, status, validTo });
const NOTHING = { added: 0, removed: 0, without_login: 0, failed: 0 };
const CREATE = `create ${patientRefOf(PATIENT)}`;

describe('SyncPatientChatGroupUseCase', () => {
  it.each(['SOLICITANTE', 'ADMISSION', 'PENDING_ADMISSION'])('%s: no order at all', async (status) => {
    const { chat, run } = setup({ patient: { status, country: 'AR' }, staff: ['s1'] });
    expect(await run()).toEqual(NOTHING);
    expect(chat.orders).toEqual([]);
  });

  it('unknown patient: no order', async () => {
    const { chat, run } = setup({ patient: null });
    expect(await run()).toEqual(NOTHING);
    expect(chat.orders).toEqual([]);
  });

  it.each(['ALTA', 'DISCHARGED'])('%s after being served: applies the participants, then closes, never reopens', async (status) => {
    const { chat, run } = setup({ patient: { status, country: 'AR' }, history: ['SEARCHING', status], staff: ['s1'] });
    await run();
    await run();
    expect(chat.orders.filter((order) => !order.startsWith('put '))).toEqual([CREATE, 'close', CREATE, 'close']);
    expect(chat.orders.findIndex((order) => order.startsWith('put '))).toBe(1);
    expect([...chat.members.values()]).toEqual(['staff']);
  });

  it('ALTA straight from the funnel: never creates a group', async () => {
    const { chat, run } = setup({ patient: { status: 'ALTA', country: 'AR' }, history: ['ADMISSION', 'ALTA'] });
    expect(await run()).toEqual(NOTHING);
    expect(chat.orders).toEqual([]);
  });

  it('served patient: puts providers as member and team as staff; yesterday is out, today and future start are in', async () => {
    const { chat, run } = setup({
      // a future start carries no end date: the rule does not look at valid_from
      allocations: [allocation('future'), allocation('today', '2026-12-29'), allocation('yesterday', '2026-12-28')],
      staff: ['s1'],
    });
    expect(await run()).toEqual({ added: 3, removed: 0, without_login: 0, failed: 0 });
    expect(chat.orders).toEqual([CREATE, 'put person-future member', 'put person-today member', 'put person-s1 staff']);
  });

  it('takes "today" from the clock of the patient country, not from UTC', async () => {
    const { chat } = setup();
    const reader: ChatGroupReaderPort = {
      findPatient: async () => ({ status: 'ACTIVE', country: 'AR' }),
      readStatusHistory: async () => [],
      readAllocations: async () => [allocation('a', '2026-12-29')],
      readStaffUids: async () => [],
      findPersonId: async (uid) => uid,
    };
    // 01:00 UTC on the 30th is still the 29th in Argentina
    await new SyncPatientChatGroupUseCase(reader, chat, () => new Date('2026-12-30T01:00:00Z')).execute(PATIENT);
    expect([...chat.members.keys()]).toEqual(['a']);
  });

  it('counts and skips a person without login, once per person', async () => {
    const { chat, run } = setup({
      allocations: [allocation('ghost'), allocation('ghost'), allocation('w1')],
      staff: ['ghost-staff'],
      withoutLogin: ['ghost', 'ghost-staff'],
    });
    expect(await run()).toEqual({ added: 1, removed: 0, without_login: 2, failed: 0 });
    expect([...chat.members.keys()]).toEqual(['person-w1']);
  });

  it('the same person in both sets enters once, as staff', async () => {
    const { chat, run } = setup({ allocations: [allocation('u1')], staff: ['u1'] });
    expect(await run()).toEqual({ added: 1, removed: 0, without_login: 0, failed: 0 });
    expect([...chat.members]).toEqual([['person-u1', 'staff']]);
  });

  it('role change is DELETE then PUT; who left is removed', async () => {
    const { chat, run } = setup({ allocations: [allocation('u1'), allocation('u2')] });
    await run();
    chat.orders.length = 0;
    const world: World = { staff: ['u1'] };
    const next = setup(world);
    for (const [personId, role] of chat.members) next.chat.members.set(personId, role);
    expect(await next.run()).toEqual({ added: 1, removed: 2, without_login: 0, failed: 0 });
    expect(next.chat.orders).toEqual([CREATE, 'delete person-u1', 'delete person-u2', 'put person-u1 staff']);
  });

  it('second run: reopens the existing group and orders no participant change', async () => {
    const { chat, run } = setup({ allocations: [allocation('u1')], staff: ['s1'] });
    await run();
    chat.orders.length = 0;
    expect(await run()).toEqual(NOTHING);
    expect(chat.orders).toEqual([CREATE, 'reopen']);
  });

  it('a refused order does not stop the others: removals and additions all tried, refused ones counted', async () => {
    const { chat, run } = setup({ allocations: [allocation('a'), allocation('b')], staff: ['s'] });
    chat.members.set('person-left', 'member');
    chat.members.set('person-stuck', 'member');
    const refuse = (personId: string) => { throw new Error(`refused ${personId}`); };
    const { addParticipant, removeParticipant } = chat;
    chat.addParticipant = async (c, personId, role) => (personId === 'person-a' ? refuse(personId) : addParticipant.call(chat, c, personId, role));
    chat.removeParticipant = async (c, personId) => (personId === 'person-left' ? refuse(personId) : removeParticipant.call(chat, c, personId));

    await expect(run()).resolves.toEqual({ added: 2, removed: 1, without_login: 0, failed: 2, refusal: 'refused person-left' });
    expect([...chat.members.keys()].sort()).toEqual(['person-b', 'person-left', 'person-s']);
  });
});
