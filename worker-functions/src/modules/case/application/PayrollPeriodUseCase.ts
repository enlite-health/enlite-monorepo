import type { StaffNameDirectory } from './ports/PresenceReviewPorts';
import { PresenceTimeScopeError, type PayrollPeriodGateway, type PeriodCommand, type PeriodReceipt, type PeriodStateView } from './ports/PresenceTimePorts';
import type { ActorCountries } from './PresenceReviewUseCase';

/**
 * Fechar e reabrir o período da folha (spec 126 F8/T805). Roda DEPOIS da guarda da célula (a rota): `payroll_period:close` fecha, `payroll_period:reopen`
 * pede e aprova a reabertura (o attendance exige OUTRO uid na 2ª etapa). O uid é sempre o do token; o país é sempre conferido contra o escopo do ator.
 */
export class PayrollPeriodUseCase {
  constructor(private readonly gateway: PayrollPeriodGateway, private readonly countriesOf: ActorCountries, private readonly staff: StaffNameDirectory) {}

  /** Estado do período, do SERVIDOR (spec 126 F10): o uid de quem pediu a reabertura vira nome + `isRequester` e nunca sai. */
  async state(cmd: PeriodCommand): Promise<PeriodStateView> {
    if (!(await this.countriesOf(cmd.actorUid)).includes(cmd.country)) throw new PresenceTimeScopeError();
    const { reopenRequestedByUid: uid, ...rest } = await this.gateway.periodState({ country: cmd.country, period: cmd.period });
    const name = uid ? (await this.staff.staffNames([uid])).get(uid) ?? null : null;
    return { ...rest, reopenRequestedByName: name, isRequester: uid !== null && uid === cmd.actorUid };
  }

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
