import type { Pool } from 'pg';
import { RequestChatPush } from '../../application/RequestChatPush';
import { FcmReminderPushSender } from '../FcmReminderPushSender';

const CONVERSATION = '22222222-2222-4222-8222-222222222222';

function build() {
  const send = jest.fn(async (_message: Record<string, unknown>) => 'id');
  const pool = { query: async () => ({ rows: [{ fcm_token_enc: 'enc' }] }) } as unknown as Pool;
  const sender = new FcmReminderPushSender(pool, { decrypt: async () => 'tok' }, () => ({ send }));
  return { send, sender };
}

describe('FcmReminderPushSender — payload sent to FCM', () => {
  it('chat push asks Android for the app string and carries no literal body', async () => {
    const { send, sender } = build();
    const recipients = { findWorkersWithPushOf: async () => ['w1'], personExists: async () => true };
    await new RequestChatPush(recipients, sender).execute({ personId: 'p1', conversationId: CONVERSATION });
    expect(send.mock.calls[0][0]).toStrictEqual({
      token: 'tok',
      notification: { title: 'Enlite' },
      data: { type: 'chat_message', conversationId: CONVERSATION },
      android: { priority: 'high', notification: { tag: CONVERSATION, bodyLocKey: 'chat_push_body' } },
    });
  });

  it('reminder push is unchanged: literal title and body, url in data, no android.notification', async () => {
    const { send, sender } = build();
    await sender.sendToActiveDevice('w1', { title: 't', body: 'b', url: 'u' });
    expect(send.mock.calls[0][0]).toStrictEqual({
      token: 'tok',
      notification: { title: 't', body: 'b' },
      data: { url: 'u' },
      android: { priority: 'high' },
    });
  });
});
