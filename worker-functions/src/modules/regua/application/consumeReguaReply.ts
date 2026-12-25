// "Isto é resposta à régua?" — a mesma pergunta do webhook da Twilio e da Luz (rota interna), num lugar só.
import type { ReportError } from './ports';
import type { ReguaReplyInput, ReguaReplyOutcome } from './replyPorts';

/**
 * true = a régua tratou (nada segue para a Luz). Falha da régua não derruba quem chamou: vira false (fail open — a mensagem
 * segue o caminho de sempre e a Luz responde). Só o nome do erro vai ao relatório (DF-22: o texto pode ter dado pessoal).
 */
export async function consumeReguaReply(
  reply: { execute(input: ReguaReplyInput): Promise<ReguaReplyOutcome> } | undefined,
  input: ReguaReplyInput,
  reportError: ReportError,
  source: string,
): Promise<boolean> {
  if (!reply) return false;
  try {
    return (await reply.execute(input)) === 'CONSUMED';
  } catch (err) {
    reportError(new Error(`reguaReply:${err instanceof Error ? err.name : 'erro'}`), { source });
    return false;
  }
}
