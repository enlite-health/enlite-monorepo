import type { ReminderPushOutcome } from '@modules/notification';
import type { ChatPushRecipients } from '../ports/WorkerDeviceRepository';

/** Fixed notice (spec 134): no message text, name or phone ever reaches the push. */
export const CHAT_PUSH_TITLE = 'Enlite';
/** String resource of the Android app. No literal body goes with it: the FCM SDK shows a literal body over the key. */
export const CHAT_PUSH_BODY_LOC_KEY = 'chat_push_body';

export interface ChatPushSender {
  sendToActiveDevice(
    workerId: string,
    message: { title: string; bodyLocKey: string; data: Record<string, string>; tag: string },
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
      bodyLocKey: CHAT_PUSH_BODY_LOC_KEY,
      data: { type: 'chat_message', conversationId },
      tag: conversationId,
    };
    const outcomes = await Promise.all(workerIds.map((id) => this.sender.sendToActiveDevice(id, message)));
    return PRECEDENCE.find((outcome) => outcomes.includes(outcome)) ?? 'no_device';
  }
}
