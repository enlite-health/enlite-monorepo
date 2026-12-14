/** Porta de push do lembrete do pré-screening (spec 120 T613): o adaptador (FCM) vive fora da aplicação e entra pelo wiring. */
export interface ReminderPushMessage {
  title: string;
  body: string;
  /** Deep link do chat da vaga. */
  url: string;
}

/** `no_device` = sem aparelho ativo com token (nada tentado); `failed` = tentou e o FCM/KMS recusou. */
export type ReminderPushOutcome = 'sent' | 'no_device' | 'failed';

export interface IReminderPush {
  sendToActiveDevice(workerId: string, message: ReminderPushMessage): Promise<ReminderPushOutcome>;
}
