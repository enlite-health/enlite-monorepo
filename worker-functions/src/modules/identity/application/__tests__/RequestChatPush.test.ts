import { CHAT_PUSH_BODY_LOC_KEY, CHAT_PUSH_TITLE, RequestChatPush } from '../RequestChatPush';
import type { ReminderPushOutcome } from '@modules/notification';

const PERSON = '11111111-1111-4111-8111-111111111111';
const CONVERSATION = '22222222-2222-4222-8222-222222222222';

function build(workers: string[], outcomes: ReminderPushOutcome[] = [], exists = true) {
  const sent: Array<[string, unknown]> = [];
  const recipients = {
    findWorkersWithPushOf: jest.fn(async () => workers),
    personExists: jest.fn(async () => exists),
  };
  const sender = {
    sendToActiveDevice: jest.fn(async (workerId: string, message: unknown) => {
      sent.push([workerId, message]);
      return outcomes[sent.length - 1] ?? 'sent';
    }),
  };
  const run = () => new RequestChatPush(recipients, sender).execute({ personId: PERSON, conversationId: CONVERSATION });
  return { run, sent, recipients };
}

describe('RequestChatPush', () => {
  it('sends the fixed notice with identifiers only, once per worker file', async () => {
    const { run, sent } = build(['w1', 'w2']);
    await expect(run()).resolves.toBe('sent');
    const message = {
      title: CHAT_PUSH_TITLE,
      bodyLocKey: CHAT_PUSH_BODY_LOC_KEY,
      data: { type: 'chat_message', conversationId: CONVERSATION },
      tag: CONVERSATION,
    };
    expect(sent).toEqual([['w1', message], ['w2', message]]);
    expect([CHAT_PUSH_TITLE, CHAT_PUSH_BODY_LOC_KEY]).toEqual(['Enlite', 'chat_push_body']);
  });

  it.each([
    [['sent', 'transient'], 'transient'],
    [['failed', 'sent'], 'sent'],
    [['no_device', 'failed'], 'failed'],
    [['no_device', 'no_device'], 'no_device'],
  ] as Array<[ReminderPushOutcome[], string]>)('with two files %j answers %s', async (outcomes, expected) => {
    await expect(build(['w1', 'w2'], outcomes).run()).resolves.toBe(expected);
  });

  it('a person without a device gets no_device and no send', async () => {
    const { run, sent } = build([]);
    await expect(run()).resolves.toBe('no_device');
    expect(sent).toHaveLength(0);
  });

  it('an unknown person is person_not_found', async () => {
    const { run, sent } = build([], [], false);
    await expect(run()).resolves.toBe('person_not_found');
    expect(sent).toHaveLength(0);
  });
});
