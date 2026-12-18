import { PresenceTimeScopeError, type AdjustmentDecision, type AdjustmentReceipt, type PendingAdjustment, type PresenceTimeGateway, type RequestAdjustmentInput, type TimeMirror } from './ports/PresenceTimePorts';
import type { ActorCountries } from './PresenceReviewUseCase';

export type RequestAdjustmentCommand = Omit<RequestAdjustmentInput, 'requestedByUid'> & { actorUid: string };

/**
 * Ajuste de hora da coordenação (spec 126 F5). Roda DEPOIS da guarda da célula (a rota): `presence_time:request` lança, `presence_time:decide` lê os
 * pendentes e decide. O uid é sempre o do ator autenticado; o país é sempre conferido contra o escopo dele (nunca o que a tela afirma).
 */
export class PresenceTimeUseCase {
  constructor(private readonly gateway: PresenceTimeGateway, private readonly countriesOf: ActorCountries) {}

  async pending(input: { actorUid: string; country?: string }): Promise<{ country: string; countries: string[]; items: PendingAdjustment[] }> {
    const countries = await this.scope(input.actorUid);
    const country = input.country ?? countries[0];
    if (!countries.includes(country)) throw new PresenceTimeScopeError();
    return { country, countries, items: await this.gateway.pending({ country }) };
  }

  async request(cmd: RequestAdjustmentCommand): Promise<AdjustmentReceipt> {
    const { actorUid, ...rest } = cmd;
    const countries = await this.scope(actorUid);
    if (!countries.includes(rest.country)) throw new PresenceTimeScopeError();
    return this.gateway.request({ ...rest, requestedByUid: actorUid });
  }

  async decide(input: { actorUid: string; adjustmentId: string; state: AdjustmentDecision }): Promise<AdjustmentReceipt> {
    const countries = await this.scope(input.actorUid);
    return this.gateway.decide({ adjustmentId: input.adjustmentId, state: input.state, decidedByUid: input.actorUid, countries });
  }

  /** Só horários, sem texto nem nome; o ator precisa ter ao menos um país concedido (a célula é da rota). */
  async mirror(input: { actorUid: string; occurrenceId: string }): Promise<TimeMirror> {
    await this.scope(input.actorUid);
    return this.gateway.mirror(input.occurrenceId);
  }

  private async scope(uid: string): Promise<string[]> {
    const countries = [...(await this.countriesOf(uid))].sort();
    if (countries.length === 0) throw new PresenceTimeScopeError();
    return countries;
  }
}
