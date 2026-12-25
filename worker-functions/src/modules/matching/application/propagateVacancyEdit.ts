/**
 * propagateVacancyEdit — o que o PUT /vacancies/:id faz DEPOIS do commit, em vaga PUBLICADA (`is_draft=false`):
 *  - horário (`schedule`) alterado → regera a descrição pública (Gemini; já grava em `talentum_description` e audita),
 *    para que feed, página da vaga e detalhe do admin mostrem o horário novo.
 * Pausa e retomada NÃO nascem aqui (semaforo-da-vaga F4). Nunca lança: a gravação local já aconteceu; a falha da
 * regeração volta como `FAILED` (campo aditivo `talentumSync` da resposta, que o front já avisa).
 */
import type { DescriptionAuditActor } from '../../integration/infrastructure/TalentumDescriptionService';

export interface VacancyEditPropagationDeps {
  describer: { generateDescription(id: string, actor?: DescriptionAuditActor): Promise<unknown> };
}

export interface VacancyEditPropagationInput {
  vacancyId: string;
  /** `is_draft = false`. Rascunho → nada é chamado. */
  published: boolean;
  scheduleChanged: boolean;
  actor?: DescriptionAuditActor;
}

export interface VacancyEditResult { status: 'OK' | 'FAILED'; message?: string }

export async function propagateVacancyEdit(
  input: VacancyEditPropagationInput,
  deps: VacancyEditPropagationDeps,
): Promise<VacancyEditResult | null> {
  if (!input.published || !input.scheduleChanged) return null;
  try {
    await deps.describer.generateDescription(input.vacancyId, input.actor);
    return { status: 'OK' };
  } catch (err) {
    console.error(`[VacancyEdit] vacancy=${input.vacancyId} step=regenerate-description failed`);
    return {
      status: 'FAILED',
      message: `No se pudo regenerar la descripción con el nuevo horario: ${err instanceof Error ? err.message : 'error'}`.slice(0, 300),
    };
  }
}
