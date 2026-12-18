import { PresenceTimeScopeError, type PayrollPeriodGateway, type PeriodCommand, type PeriodReceipt } from './ports/PresenceTimePorts';
import type { ActorCountries } from './PresenceReviewUseCase';

/**
 * Fechar e reabrir o período da folha (spec 126 F8/T805). Roda DEPOIS da guarda da célula (a rota): `payroll_period:close` fecha, `payroll_period:reopen`
 * pede e aprova a reabertura (o attendance exige OUTRO uid na 2ª etapa). O uid é sempre o do token; o país é sempre conferido contra o escopo do ator.
 */
export class PayrollPeriodUseCase {
  constructor(private readonly gateway: PayrollPeriodGateway, private readonly countriesOf: ActorCountries) {}

  close(cmd: PeriodCommand): Promise<PeriodReceipt> {
    return this.scoped(cmd, () => this.gateway.closePeriod(cmd));
  }

  requestReopen(cmd: PeriodCommand): Promise<PeriodReceipt> {
    return this.scoped(cmd, () => this.gateway.requestReopen(cmd));
  }

  approveReopen(cmd: PeriodCommand): Promise<PeriodReceipt> {
    return this.scoped(cmd, () => this.gateway.approveReopen(cmd));
  }

  private async scoped(cmd: PeriodCommand, go: () => Promise<PeriodReceipt>): Promise<PeriodReceipt> {
    if (!(await this.countriesOf(cmd.actorUid)).includes(cmd.country)) throw new PresenceTimeScopeError();
    return go();
  }
}
