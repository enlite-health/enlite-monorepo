import type { PrescreeningQuestionnaireSource } from './PrescreeningQuestionnairePort';

/** O que o use case enxerga dentro da unidade de trabalho: a leitura das perguntas e o recibo da carga. */
export interface QuestionnaireLoadTx {
  /** Lê pela MESMA conexão que segura a trava (um Pool de 1 conexão não pode travar a carga). */
  source: PrescreeningQuestionnaireSource;
  /** Grava o recibo `prescreening_questionnaire_load` (upsert). Só vale se a unidade terminar em COMMIT. */
  markLoaded(): Promise<void>;
}

/**
 * Unidade de trabalho da carga (spec 120 §9.2): trava + leitura + PUT + recibo numa transação só.
 * `work` rejeitou → ROLLBACK e o erro volta intacto (nenhum recibo fica).
 */
export interface QuestionnaireLoadUnitOfWork {
  run<T>(jobPostingId: string, work: (tx: QuestionnaireLoadTx) => Promise<T>): Promise<T>;
}
