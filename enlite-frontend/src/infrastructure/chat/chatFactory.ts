/** Builds the panel chat session. The engine adapter is loaded only here, on demand, out of the main bundle. */
import { ChatSession } from '@application/use-cases/chat/ChatSession';
import { ChatNotConfiguredError } from '@domain/repositories/ChatGateway';
import { ENV } from '@infrastructure/config/env';
import { FirebaseAuthService } from '@infrastructure/services/FirebaseAuthService';
import { CaseLabelsApiService } from './CaseLabelsApiService';
import { ChatServiceApi } from './ChatServiceApi';
import { ParticipantsApiService } from './ParticipantsApiService';

export async function createChatSession(): Promise<ChatSession> {
  const { CHAT_BASE_URL: baseUrl, CHAT_API_KEY: apiKey } = ENV;
  if (!baseUrl || !apiKey) throw new ChatNotConfiguredError('chat is not configured');
  const { EngineChatGateway } = await import('./engine/EngineChatGateway');
  const authService = new FirebaseAuthService();
  const getToken = () => authService.getIdToken();
  const gateway = new EngineChatGateway({ baseUrl, apiKey, getToken, api: new ChatServiceApi(baseUrl, getToken) });
  return new ChatSession(
    gateway,
    new CaseLabelsApiService(),
    new ParticipantsApiService(),
    () => crypto.randomUUID(),
    () => new Date(),
  );
}
