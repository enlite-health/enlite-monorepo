import { canReceive } from '../domain/canReceive';
import { personLimitDenial } from '../domain/personLimit';
import { nextSendableAt } from '../domain/ReguaClock';
import type { ReguaInstanceRow, ReguaStepRow, ReportError } from './ports';
import type { EmailSender, ReguaLinkSigner, ReguaMessageComposer, ReguaOutbox } from './ports';
import { OpenNextPrescreeningUseCase } from './OpenNextPrescreeningUseCase';
import { applyPlan, eventPlan, stepFiredEvent, stillApplies } from './reguaMachines';
import type { ReguaDeps } from './reguaMachines';
import type { StepCode } from '../domain/types';

export type FireOutcome = 'SENT' | 'SKIPPED' | 'CANCELLED' | 'RESCHEDULED' | 'FIRED' | 'IGNORED';
export type FireResult = { outcome: FireOutcome; skipReason?: string };

// DF-10: o S4 segue o horário do encuadre, não a janela 8–21 h.
const OUTSIDE_WINDOW_RULE: StepCode[] = ['S4_24H', 'S4_15M', 'S4_24H_RE', 'S4_15M_RE'];
// SUP-4: "desinteresse < 30 d" barra o CONVITE; a R (resposta ao próprio declínio) e as demais réguas seguem.
const INVITE_STEPS: StepCode[] = ['C0', 'C_L1', 'C_L2', 'C_E'];

export type FireStepDeps = ReguaDeps & {
  composer: ReguaMessageComposer;
  outbox: ReguaOutbox;
  email: EmailSender;
  signer: ReguaLinkSigner;
  reportError: ReportError;
  /** `canReceive`: `is_test` só barra em produção (o stack de teste usa fixture `is_test` com o sink de e-mail). */
  isProduction: boolean;
};

/**
 * O Cloud Tasks agenda pelo segundo (o CloudTasksClient corta os milissegundos): a task chega até 1 s antes do
 * due_at. Sem folga, o disparo virava IGNORED e o passo ficava SCHEDULED para sempre (prd, 18/12/2026: 201 passos).
 * 5 s cobre o corte + relógio. Task velha de passo reagendado (SUP-29) segue ignorada quando o due_at andou mais de 5 s;
 * o único reagendamento menor é o C_L2_YES (YES repetido em segundos): a task velha dispara uma vez e a nova vira IGNORED.
 */
const TASK_EARLY_TOLERANCE_MS = 5_000;

/** 4xx do SendGrid (menos 408/429) = o provedor recusou a mensagem; o resto (5xx, rede) a task re-tenta. */
const isPermanent = (err: unknown): boolean => {
  const code = (err as { code?: unknown } | null)?.code;
  return typeof code === 'number' && code >= 400 && code < 500 && code !== 408 && code !== 429;
};

/**
 * Dispara um passo (Cloud Tasks → rota interna). Idempotente: só age em SCHEDULED, due_at <= agora e instância aberta.
 * Guarda de envio (DF-18) aplicada aqui nos dois meios; o outbox repete opt-out/is_test para o WhatsApp.
 */
export class FireStepUseCase {
  private readonly next: OpenNextPrescreeningUseCase;

  constructor(private readonly d: FireStepDeps) {
    this.next = new OpenNextPrescreeningUseCase(d);
  }

  async execute(stepId: string): Promise<FireResult> {
    const step = await this.d.repo.getStep(stepId);
    if (!step || step.status !== 'SCHEDULED') return { outcome: 'IGNORED' };
    if (step.dueAt.getTime() - TASK_EARLY_TOLERANCE_MS > this.d.clock.now().getTime()) return { outcome: 'IGNORED' }; // SUP-29: task velha de um passo reagendado
    const instance = await this.d.repo.getInstance(step.instanceId);
    if (!instance || instance.endedAt) {
      await this.d.repo.cancelSteps(step.instanceId, [step.stepCode]);
      return { outcome: 'CANCELLED' };
    }
    // The OK answers who has just finished, so it does not depend on the questionnaire being pending.
    if (step.stepCode !== 'OK' && !(await stillApplies(this.d, instance))) {
      const okPending = (await this.d.repo.listSteps(instance.id)).some((s) => s.stepCode === 'OK' && s.status === 'SCHEDULED');
      const plan = okPending // finished with this step still pending: only this step goes, the OK ends the sequence
        ? { schedule: [], cancel: [step.stepCode] }
        : await eventPlan(this.d, instance, { regua: 'R03_PRESCREENING', event: { type: 'STOPPED' } });
      // The next one opens BEFORE this one stops: a retry after a failure finds the step still SCHEDULED and passes the turn again.
      await this.next.execute(instance.workerId, instance.jobPostingId);
      if (plan) await applyPlan(this.d, instance, plan);
      return { outcome: 'CANCELLED' };
    }
    if (step.medium === 'TIMER') { // SUP-22: não envia; a máquina decide sinal/fim
      await this.d.repo.markFired(step.id);
      await this.afterFire(instance, step);
      return { outcome: 'FIRED' };
    }
    return this.message(instance, step);
  }

  private async message(instance: ReguaInstanceRow, step: ReguaStepRow): Promise<FireResult> {
    const { repo, facts, clock } = this.d;
    const recipient = await facts.recipient(instance.workerId);
    if (!recipient) return this.skip(instance, step, 'WORKER_NOT_FOUND');
    const now = clock.now();
    const lastDeclinedAt = INVITE_STEPS.includes(step.stepCode) ? await repo.lastDeclinedAt(instance.workerId, now) : null;
    const verdict = canReceive({ ...recipient, lastDeclinedAt, isProduction: this.d.isProduction, now });
    if (!verdict.ok) return this.skip(instance, step, verdict.reason);

    if (!OUTSIDE_WINDOW_RULE.includes(step.stepCode)) {
      const { tz } = await facts.contextFacts(instance.workerId, instance.jobPostingId);
      const dueAt = nextSendableAt(now, tz);
      if (dueAt.getTime() !== now.getTime()) { // fora de 8–21 h: o MESMO passo vai para as 8 h seguintes
        await repo.scheduleSteps(instance.id, [{ stepCode: step.stepCode, medium: step.medium, variant: step.variant, dueAt }]);
        await this.d.scheduler.schedule(step.id, dueAt);
        return { outcome: 'RESCHEDULED' };
      }
    }
    return step.medium === 'EMAIL' ? this.sendEmail(instance, step, recipient.country, recipient.email) : this.sendWhatsApp(instance, step, recipient.country);
  }

  private async sendWhatsApp(instance: ReguaInstanceRow, step: ReguaStepRow, country: string | null): Promise<FireResult> {
    const msg = await this.d.composer.compose({ step, instance, country, linkToken: null });
    if (msg?.medium !== 'WHATSAPP') return this.skip(instance, step, 'NO_TEMPLATE');
    const { facts, clock } = this.d;
    const usage = await facts.marketingUsage(instance.workerId, clock.now());
    // Skipped, never postponed: the e-mail of the same step still goes out (spec 136).
    const denial = personLimitDenial({
      regua: instance.regua, stepCode: step.stepCode, category: await facts.templateCategory(msg.templateSlug),
      marketingLast24h: usage.last24h, metaLimitedLast24h: usage.metaLimited, channel: 'WHATSAPP',
    });
    if (denial) return this.skip(instance, step, denial);
    // SUP-15: o outbox da régua sai sempre pela Twilio (roteamento no OutboxProcessor, pelo prefixo do slug).
    const { outboxId } = await this.d.outbox.enqueue({
      workerId: instance.workerId, jobPostingId: instance.jobPostingId, templateSlug: msg.templateSlug, variables: msg.variables,
    });
    await this.d.repo.markQueued(step.id, { outboxId });
    await this.afterFire(instance, step);
    return { outcome: 'SENT' };
  }

  private async sendEmail(instance: ReguaInstanceRow, step: ReguaStepRow, country: string | null, to: string | null): Promise<FireResult> {
    if (!to) return this.skip(instance, step, 'NO_EMAIL');
    const linkToken = this.d.signer.sign(step.id);
    if (!linkToken) return this.skip(instance, step, 'NO_LINK_SECRET'); // SUP-17: todo e-mail leva link de baixa
    const msg = await this.d.composer.compose({ step, instance, country, linkToken });
    if (msg?.medium !== 'EMAIL') return this.skip(instance, step, 'NO_TEMPLATE');
    let messageId: string;
    try {
      ({ messageId } = await this.d.email.send({ to, subject: msg.subject, html: msg.html }));
    } catch (err) {
      if (!isPermanent(err)) throw err;
      // DF-22: só o code (o texto do erro pode ecoar o endereço).
      const failure = new Error(String((err as { code: number }).code));
      failure.name = 'ReguaEmailFailed';
      this.d.reportError(failure, { source: 'FireStepUseCase:email', stepId: step.id });
      return this.skip(instance, step, 'EMAIL_FAILED');
    }
    await this.d.repo.markQueued(step.id, { emailMessageId: messageId });
    await this.afterFire(instance, step);
    return { outcome: 'SENT' };
  }

  private async skip(instance: ReguaInstanceRow, step: ReguaStepRow, skipReason: string): Promise<FireResult> {
    await this.d.repo.markSkipped(step.id, skipReason);
    await this.afterFire(instance, step);
    return { outcome: 'SKIPPED', skipReason };
  }

  /** Só quando o ÚLTIMO meio do passo sai a máquina é avisada: o fim da sequência não pode cancelar o e-mail irmão. */
  private async afterFire(instance: ReguaInstanceRow, step: ReguaStepRow): Promise<void> {
    const steps = await this.d.repo.listSteps(instance.id);
    if (steps.some((s) => s.stepCode === step.stepCode && s.status === 'SCHEDULED')) return;
    const ev = stepFiredEvent(instance.regua, step.stepCode);
    const plan = ev && (await eventPlan(this.d, instance, ev));
    if (plan) await applyPlan(this.d, instance, plan);
  }
}
