// Doubles em memória das portas da régua (spec 123 §9.1). Não é teste (fora do testMatch): só apoio ao reguaUseCases.test.ts.
// Dados inventados; nenhuma rede, nenhum canal real.
import type {
  Clock, EmailSender, MarketingUsage, ReguaContextFacts, ReguaFactsReader, ReguaInstanceRow, ReguaLinkSigner, ReguaMessage,
  ReguaMessageComposer, ReguaOutbox, ReguaRecipient, ReguaRepository, ReguaScheduler, ReguaStepRow, WorkerVacancyRow,
} from '../ports';
import type { DeclineReason } from '../../domain/regua01Invite';
import type { EndReason, RecruiterSignalKind, ReguaKind, StepCode, StepSpec } from '../../domain/types';

export class FakeClock implements Clock {
  constructor(public current: Date) {}
  now(): Date { return this.current; }
}

export class InMemoryReguaRepository implements ReguaRepository {
  instances: ReguaInstanceRow[] = [];
  steps: ReguaStepRow[] = [];
  refs = new Map<string, { outboxId?: string; emailMessageId?: string }>();
  signals: { instanceId: string; kind: RecruiterSignalKind }[] = [];
  vacancies: WorkerVacancyRow[] = [];
  declinedAt: Date | null = null;
  declineReasons: { workerId: string; jobPostingId: string; reason: DeclineReason }[] = [];
  private seq = 0;

  async openInstance(i: { regua: ReguaKind; workerId: string; jobPostingId: string | null; startedAt: Date }) {
    const dup = this.instances.some((x) => !x.endedAt && x.regua === i.regua && x.workerId === i.workerId && x.jobPostingId === i.jobPostingId);
    if (dup) return null;
    const row: ReguaInstanceRow = { id: `inst-${++this.seq}`, ...i, endedAt: null, endReason: null };
    this.instances.push(row);
    return row;
  }
  async findOpenInstances(f: { workerId: string; regua?: ReguaKind; jobPostingId?: string | null }) {
    return this.instances.filter((x) => !x.endedAt && x.workerId === f.workerId && (!f.regua || x.regua === f.regua)
      && (f.jobPostingId === undefined || x.jobPostingId === f.jobPostingId));
  }
  async findOpenInstancesByVacancy(regua: ReguaKind, jobPostingId: string) {
    return this.instances.filter((x) => !x.endedAt && x.regua === regua && x.jobPostingId === jobPostingId);
  }
  async getInstance(id: string) { return this.instances.find((x) => x.id === id) ?? null; }
  async endInstance(id: string, reason: EndReason, endedAt: Date) {
    const x = this.instances.find((i) => i.id === id)!;
    x.endedAt = endedAt; x.endReason = reason;
  }
  async scheduleSteps(instanceId: string, specs: StepSpec[]) {
    return specs.map((s) => {
      const found = this.steps.find((x) => x.instanceId === instanceId && x.stepCode === s.stepCode && x.medium === s.medium);
      if (found) { if (found.status === 'SCHEDULED') found.dueAt = s.dueAt; return found; }
      const row: ReguaStepRow = {
        id: `step-${++this.seq}`, instanceId, stepCode: s.stepCode, medium: s.medium, variant: s.variant, dueAt: s.dueAt,
        status: s.skipReason ? 'SKIPPED' : 'SCHEDULED', skipReason: s.skipReason ?? null, offeredSlots: s.offeredSlots ?? null,
      };
      this.steps.push(row);
      return row;
    });
  }
  async cancelSteps(instanceId: string, codes: StepCode[]) {
    this.steps.filter((s) => s.instanceId === instanceId && codes.includes(s.stepCode) && s.status === 'SCHEDULED')
      .forEach((s) => { s.status = 'CANCELLED'; });
  }
  async getStep(id: string) { return this.steps.find((s) => s.id === id) ?? null; }
  async listSteps(instanceId: string) { return this.steps.filter((s) => s.instanceId === instanceId); }
  async markQueued(id: string, ref: { outboxId?: string; emailMessageId?: string }) {
    const s = this.steps.find((x) => x.id === id)!;
    if (s.status === 'SCHEDULED') { s.status = 'QUEUED'; this.refs.set(id, ref); }
  }
  async markSkipped(id: string, reason: string) {
    const s = this.steps.find((x) => x.id === id)!;
    if (s.status === 'SCHEDULED') { s.status = 'SKIPPED'; s.skipReason = reason; }
  }
  async markFired(id: string) {
    const s = this.steps.find((x) => x.id === id)!;
    if (s.status === 'SCHEDULED') s.status = 'FIRED';
  }
  async currentStep(instanceId: string) {
    return this.steps.filter((s) => s.instanceId === instanceId && s.status === 'SCHEDULED').sort((a, b) => +a.dueAt - +b.dueAt)[0] ?? null;
  }
  async listWorkerVacancies() { return this.vacancies; }
  async lastDeclinedAt() { return this.declinedAt; }
  async recordDeclineReason(workerId: string, jobPostingId: string, reason: DeclineReason) {
    this.declineReasons.push({ workerId, jobPostingId, reason });
    return true;
  }
  async openSignal(instanceId: string, kind: RecruiterSignalKind) {
    if (!this.signals.some((s) => s.instanceId === instanceId && s.kind === kind)) this.signals.push({ instanceId, kind });
  }
  async signalKinds(instanceId: string) { return this.signals.filter((s) => s.instanceId === instanceId).map((s) => s.kind); }

  step(code: StepCode, medium: ReguaStepRow['medium'], instanceId?: string): ReguaStepRow {
    const s = this.steps.find((x) => x.stepCode === code && x.medium === medium && (!instanceId || x.instanceId === instanceId));
    if (!s) throw new Error(`passo ${code}/${medium} não existe`);
    return s;
  }
  has(code: StepCode): boolean { return this.steps.some((s) => s.stepCode === code); }
}

export class FakeScheduler implements ReguaScheduler {
  scheduled: { stepId: string; dueAt: Date }[] = [];
  cancelled: string[] = [];
  async schedule(stepId: string, dueAt: Date) { this.scheduled.push({ stepId, dueAt }); }
  async cancel(stepId: string, _dueAt?: Date) { this.cancelled.push(stepId); }
}

export class FakeEmailSender implements EmailSender {
  sent: { to: string; subject: string; html: string }[] = [];
  failWith: unknown = null;
  async send(i: { to: string; subject: string; html: string }) {
    if (this.failWith) throw this.failWith;
    this.sent.push(i);
    return { messageId: `test-sink-${this.sent.length}` };
  }
}

export class FakeOutbox implements ReguaOutbox {
  rows: { workerId: string; jobPostingId: string | null; templateSlug: string; variables: Record<string, string> }[] = [];
  async enqueue(i: { workerId: string; jobPostingId: string | null; templateSlug: string; variables: Record<string, string> }) {
    this.rows.push(i);
    return { outboxId: `outbox-${this.rows.length}` };
  }
}

export class FakeFacts implements ReguaFactsReader {
  recipientRow: ReguaRecipient | null = {
    country: 'AR', hasLink: true, optedOut: false, isTest: false, email: 'worker.qa@example.test',
  };
  facts: ReguaContextFacts = { tz: 'America/Argentina/Buenos_Aires', priority: null, hasRecruiterCalendar: true, pendingItem: false };
  async recipient() { return this.recipientRow; }
  async contextFacts() { return this.facts; }
  category: string | null = null;
  usage: MarketingUsage = { last24h: 0, metaLimited: false };
  owes = true;
  /** Vacancies whose questionnaire is no longer owed, one by one (`owes` turns all of them off). */
  done = new Set<string>();
  /** Pending questionnaires in the order of the turn. */
  pending: string[] = [];
  async owesPrescreening(_workerId: string, jobPostingId: string) { return this.owes && !this.done.has(jobPostingId); }
  async nextPrescreening(_workerId: string, exceptJobPostingId: string | null) {
    return this.pending.find((v) => v !== exceptJobPostingId && !this.done.has(v)) ?? null;
  }
  async templateCategory() { return this.category; }
  async marketingUsage() { return this.usage; }
}

export class FakeComposer implements ReguaMessageComposer {
  inputs: { step: ReguaStepRow; country: string | null; linkToken: string | null }[] = [];
  async compose(i: { step: ReguaStepRow; instance: ReguaInstanceRow; country: string | null; linkToken: string | null }): Promise<ReguaMessage | null> {
    this.inputs.push({ step: { ...i.step }, country: i.country, linkToken: i.linkToken });
    return i.step.medium === 'EMAIL'
      ? { medium: 'EMAIL', subject: 'assunto QA', html: `<a href="https://x.test/${i.linkToken}">baixa</a>` }
      : { medium: 'WHATSAPP', templateSlug: `regua_${i.step.stepCode.toLowerCase()}`, variables: {} };
  }
}

export class FakeLinkSigner implements ReguaLinkSigner {
  constructor(public secret: boolean = true) {}
  sign(stepId: string) { return this.secret ? `tok-${stepId}` : null; }
}
