import axios from 'axios';
import { Result } from '@shared/utils/Result';
import { MessageSentResult, SendWhatsAppOptions } from '../../domain/IMessagingService';
import { MessageTemplateRepository } from '../MessageTemplateRepository';
import { ChatwootClient } from '../ChatwootClient';
import { TwilioMessagingService } from '../TwilioMessagingService';

/**
 * Desfecho do dublê quando o stub está FORA DO AR: recusa DETERMINÍSTICA (nunca o desfecho ambíguo "sem resposta").
 * Assim uma suíte que toca a perna Twilio sem subir o stub não vira `failed unknown outcome:` nem põe o prestador
 * em COOLDOWN (spec 106, DF-11 / N3). A classificação ambígua real vive no unit do `TwilioMessagingService` (103).
 */
export const TWILIO_TEST_DOUBLE_UNREACHABLE = 'TWILIO_TEST_DOUBLE_UNREACHABLE';

/**
 * Dublê do Twilio para o stack de teste (spec 106, DF-11): troca a perna Twilio por um POST HTTP ao stub local.
 * Só a fábrica (`buildMessagingService`) o instancia, e só com `NODE_ENV === 'test'` + `TWILIO_MESSAGING_DOUBLE_URL`.
 * NUNCA toca api.twilio.com. Não loga telefone nem variável de template.
 *   2xx → ok · 4xx/5xx do stub → recusa `Twilio error: <status>` · conexão recusada/sem resposta → UNREACHABLE.
 */
export class TwilioStubMessagingService extends TwilioMessagingService {
  constructor(
    templateRepo: MessageTemplateRepository,
    chatwootClient: ChatwootClient | null,
    private readonly stubUrl: string,
  ) {
    super(templateRepo, chatwootClient);
  }

  async sendWhatsApp(options: SendWhatsAppOptions): Promise<Result<MessageSentResult>> {
    return this.post({ to: options.to, templateSlug: options.templateSlug, variables: options.variables ?? {} });
  }

  async sendWithContentSid(
    to: string,
    contentSid: string,
    contentVariables: Record<string, string>,
  ): Promise<Result<MessageSentResult>> {
    return this.post({ to, contentSid, variables: contentVariables });
  }

  private async post(body: Record<string, unknown>): Promise<Result<MessageSentResult>> {
    try {
      const res = await axios.post(this.stubUrl, body, { timeout: 5000, validateStatus: () => true });
      if (res.status >= 200 && res.status < 300) {
        const data = (res.data ?? {}) as { sid?: string; status?: string };
        return Result.ok<MessageSentResult>({
          externalId: data.sid ?? 'SMSTUB',
          status: data.status ?? 'queued',
          to: String(body.to),
        });
      }
      return Result.fail<MessageSentResult>(`Twilio error: ${res.status}`);
    } catch {
      return Result.fail<MessageSentResult>(TWILIO_TEST_DOUBLE_UNREACHABLE);
    }
  }
}
