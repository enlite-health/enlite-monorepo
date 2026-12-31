/** Spec 134, phase 13, D1: discharge processed before the provider's exit event. */
import type { ItineraryAllocation, ParticipantRole } from '../../domain/chatGroupRules';
import type { ChatGroupReaderPort, ChatOrdersPort } from '../ports/ChatGroupPorts';
import { SyncCountryChatGroupsUseCase } from '../SyncCountryChatGroupsUseCase';
import { SyncPatientChatGroupUseCase } from '../SyncPatientChatGroupUseCase';

const NOW = new Date('2026-12-30T15:00:00Z');

/** In-memory chat-service: a removed participant keeps the row, with `leftAt` (what denies the key there). */
class FakeChat implements ChatOrdersPort {
  readonly rows = new Map<string, { role: ParticipantRole; leftAt: Date | null }>();
  state: 'none' | 'open' | 'closed' = 'none';

  async createCaseGroup() {
    const alreadyExisted = this.state !== 'none';
    if (!alreadyExisted) this.state = 'open';
    return { conversationId: 'c1', alreadyExisted };
  }
  async reopen() { this.state = 'open'; }
  async close() { this.state = 'closed'; }
  async listParticipants() {
    return [...this.rows].filter(([, row]) => row.leftAt === null).map(([personId, { role }]) => ({ personId, role, account: null }));
  }
  async addParticipant(_: string, personId: string, role: ParticipantRole) {
    this.rows.set(personId, { role, leftAt: null });
  }
  async removeParticipant(_: string, personId: string) {
    const row = this.rows.get(personId);
    if (row) row.leftAt ??= NOW;
  }
}

describe('SyncPatientChatGroupUseCase: discharge', () => {
  it.each(['ALTA', 'DISCHARGED'])('%s processed before the exit event: the ex-provider leaves, the team stays, the group closes', async (discharged) => {
    let status = 'ACTIVE';
    let allocations: ItineraryAllocation[] = [{ uid: 'provider', status: 'ACTIVE', validTo: null }];
    const chat = new FakeChat();
    const reader: ChatGroupReaderPort = {
      findPatient: async () => ({ status, country: 'AR' }),
      readStatusHistory: async () => ['ACTIVE', status],
      readAllocations: async () => allocations,
      readStaffUids: async () => ['staff'],
      findPersonId: async (uid) => `person-${uid}`,
    };
    const useCase = new SyncPatientChatGroupUseCase(reader, chat, () => NOW);
    await useCase.execute('11111111-1111-4111-8111-111111111111');
    expect(chat.rows.get('person-provider')).toEqual({ role: 'member', leftAt: null });

    // The panel only discharges after the allocation is ended; the exit event is still queued.
    allocations = [{ uid: 'provider', status: 'ENDED', validTo: '2026-12-30' }];
    status = discharged;
    await useCase.execute('11111111-1111-4111-8111-111111111111');

    expect(chat.rows.get('person-provider')).toEqual({ role: 'member', leftAt: NOW });
    expect(chat.rows.get('person-staff')).toEqual({ role: 'staff', leftAt: null });
    expect(chat.state).toBe('closed');
  });

  it('the daily run removes the ex-provider left in the closed group of a discharged patient, without reopening it', async () => {
    const chat = new FakeChat();
    chat.state = 'closed';
    chat.rows.set('person-provider', { role: 'member', leftAt: null });
    const reopen = jest.spyOn(chat, 'reopen');
    const reader: ChatGroupReaderPort = {
      findPatient: async () => ({ status: 'DISCHARGED', country: 'AR' }),
      readStatusHistory: async () => ['ACTIVE', 'DISCHARGED'],
      readAllocations: async () => [{ uid: 'provider', status: 'ENDED', validTo: '2026-12-01' }],
      readStaffUids: async () => ['staff'],
      findPersonId: async (uid) => `person-${uid}`,
    };
    const daily = new SyncCountryChatGroupsUseCase(
      { listSyncCandidates: async () => ['11111111-1111-4111-8111-111111111111'] },
      new SyncPatientChatGroupUseCase(reader, chat, () => NOW),
      () => {},
    );

    expect(await daily.execute('AR')).toEqual({ checked: 1, failures: 0 });
    expect(chat.rows.get('person-provider')).toEqual({ role: 'member', leftAt: NOW });
    expect(chat.rows.get('person-staff')).toEqual({ role: 'staff', leftAt: null });
    expect(chat.state).toBe('closed');
    expect(reopen).not.toHaveBeenCalled();
  });
});
