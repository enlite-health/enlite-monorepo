import type { Response } from 'express';

/** Mensagem es + pt-BR (spec 120 §9.2); a tela traduz pelo código `QUESTIONNAIRE_LOAD_FAILED` (chave i18n de mesmo nome). */
const MESSAGES = {
  es: 'Las preguntas se guardaron, pero la vacante no recibe postulaciones hasta cargarlas. Guardá las preguntas de nuevo para reintentar.',
  'pt-BR': 'As perguntas foram salvas, mas a vaga não recebe candidaturas até que sejam carregadas. Salve as perguntas de novo para tentar outra vez.',
} as const;

/** 502 com o código estável: o banco gravou, a cópia no prescreening-service não chegou. */
export function sendQuestionnaireLoadFailed(res: Response): void {
  res.status(502).json({ success: false, code: 'QUESTIONNAIRE_LOAD_FAILED', error: MESSAGES.es, messages: MESSAGES });
}
