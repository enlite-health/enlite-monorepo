import type { ReminderPushOutcome } from '@modules/notification';
import type { ChatPushRecipients } from '../ports/WorkerDeviceRepository';

/** Fixed notice (spec 134): no message text, name or phone ever reaches the push. */
export const CHAT_PUSH_TITLE = 'Enlite';
export const CHAT_PUSH_BODY = 'Tenés un mensaje nuevo.';

export interface ChatPushSender {
  sendToActiveDevice(
    workerId: string,
    message: { title: string; body: string; data: Record<string, string>; tag: string },
  ): Promise<ReminderPushOutcome>;
}

export type ChatPushOutcome = ReminderPushOutcome | 'person_not_found';

/** A person with more than one worker file gets one send per file; the first outcome found in this order answers. */
const PRECEDENCE = ['transient', 'sent', 'failed'] as const;

export class RequestChatPush {
  constructor(
    private readonly recipients: ChatPushRecipients,
    private readonly sender: ChatPushSender,
  ) {}

  async execute({ personId, conversationId }: { personId: string; conversationId: string }): Promise<ChatPushOutcome> {
    const workerIds = await this.recipients.findWorkersWithPushOf(personId);
    if (workerIds.length === 0) return (await this.recipients.personExists(personId)) ? 'no_device' : 'person_not_found';
    // Never an `order` key in `data`: the app reads it as "wipe this device".
    const message = {
      title: CHAT_PUSH_TITLE,
      body: CHAT_PUSH_BODY,
      data: { type: 'chat_message', conversationId },
      tag: conversationId,
    };
    const outcomes = await Promise.all(workerIds.map((id) => this.sender.sendToActiveDevice(id, message)));
    return PRECEDENCE.find((outcome) => outcomes.includes(outcome)) ?? 'no_device';
  }
}
