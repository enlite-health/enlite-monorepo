// Cola entre os casos de uso e as 4 máquinas puras do domínio (spec 123 §9.1): monta o contexto, deriva o estado
// dos passos da instância e aplica o Plan. Aqui não há regra de negócio nova — só leitura e escrita pelas portas.
import * as r01 from '../domain/regua01Invite';
import * as r02 from '../domain/regua02PendingProfile';
import * as r03 from '../domain/regua03Prescreening';
import * as r04 from '../domain/regua04Encuadre';
import type { Plan, ReguaKind, StepCode } from '../domain/types';
import type { Clock, ReguaFactsReader, ReguaInstanceRow, ReguaRepository, ReguaScheduler, ReguaStepRow } from './ports';

export type ReguaDeps = { repo: ReguaRepository; scheduler: ReguaScheduler; clock: Clock; facts: ReguaFactsReader };
export type ReguaKey = { regua: ReguaKind; workerId: string; jobPostingId: string | null };

/** A escolha 1/2/3 do AT: lê o horário gravado no passo (SUP-24), nunca reconsulta a agenda. */
export type SlotPicked = { type: 'SLOT_PICKED'; choice: 1 | 2 | 3 };
export type ReguaEvent =
  | { regua: 'R01_INVITE'; event: r01.R01Event }
  | { regua: 'R02_PENDING_PROFILE'; event: r02.R02Event }
  | { regua: 'R03_PRESCREENING'; event: r03.R03Event }
  | { regua: 'R04_ENCUADRE'; event: r04.R04Event | SlotPicked };

/**
 * The sequence opens up to 15 min after the application (events sweep) and lasts 4 days, so the stop event may come before it opens
 * or be lost: the current state is read again at opening and before each step (prd, 28/12/2026: about 60% of the reminders were wrong).
 */
export async function stillApplies(d: Pick<ReguaDeps, 'facts' | 'repo' | 'clock'>, key: ReguaKey): Promise<boolean> {
  if (key.regua !== 'R03_PRESCREENING' || !key.jobPostingId) return true;
  return (await d.facts.owesPrescreening(key.workerId, key.jobPostingId)) && hasTheTurn(d, key);
}

const STALE_STEP_MS = 60 * 60_000;

/** Spec 137: one questionnaire sequence per person. The oldest open one that is still owed has the turn; the others wait. */
async function hasTheTurn(d: Pick<ReguaDeps, 'facts' | 'repo' | 'clock'>, key: ReguaKey): Promise<boolean> {
  for (const i of await d.repo.findOpenInstances({ workerId: key.workerId, regua: 'R03_PRESCREENING' })) {
    if (i.jobPostingId === key.jobPostingId) return true;
    const steps = await d.repo.listSteps(i.id);
    // With an OK the questionnaire is finished, even while the completion is still inside the transaction of the event.
    const finished = steps.some((s) => s.stepCode === 'OK');
    // A sequence whose task was lost never ends by itself: with nothing left to send it must not hold the person forever.
    const alive = steps.some((s) => s.status === 'SCHEDULED' && +s.dueAt > +d.clock.now() - STALE_STEP_MS);
    if (!finished && alive && i.jobPostingId && (await d.facts.owesPrescreening(i.workerId, i.jobPostingId))) return false;
  }
  return true;
}

const OFFER_ORDER: StepCode[] = ['S2_RE', 'S4B', 'S2']; // desempate quando duas ofertas têm o mesmo due_at

export async function startPlan(d: ReguaDeps, key: ReguaKey): Promise<Plan> {
  const now = d.clock.now();
  const f = await d.facts.contextFacts(key.workerId, key.jobPostingId);
  switch (key.regua) {
    case 'R01_INVITE':
      return r01.start({ now, tz: f.tz, workerId: key.workerId, jobPostingId: key.jobPostingId ?? '', priority: f.priority });
    case 'R02_PENDING_PROFILE':
      return r02.start({ now, tz: f.tz, vacancyCount: (await d.repo.listWorkerVacancies(key.workerId)).length });
    case 'R03_PRESCREENING':
      return r03.start(await r03Ctx(d, key, now, f.tz, f.pendingItem));
    case 'R04_ENCUADRE':
      return r04.start({ now, tz: f.tz, hasRecruiterCalendar: f.hasRecruiterCalendar });
  }
}

const r03Ctx = async (d: ReguaDeps, key: ReguaKey, now: Date, tz: string, pendingItem: boolean): Promise<r03.R03Ctx> => ({
  now, tz, pendingItem, r02Open: (await d.repo.findOpenInstances({ workerId: key.workerId, regua: 'R02_PENDING_PROFILE' })).length > 0,
});

function r04Phase(instance: ReguaInstanceRow, steps: ReguaStepRow[], validateOpened: boolean): r04.R04Phase {
  if (instance.endedAt) return 'ENDED';
  const has = (c: StepCode): boolean => steps.some((s) => s.stepCode === c);
  if (has('S4B')) return has('S3_RE') ? 'CONFIRMED' : 'NO_SHOW';
  if (has('S3')) return 'CONFIRMED';
  if (has('S2') || has('S2_RE')) return 'OFFERED';
  return validateOpened ? 'IN_DOUBT' : 'S0'; // em dúvida só deixa o sinal; sem passo novo
}

/** Última oferta de 3 horários gravada na instância (S2, S2_RE ou S4B). */
function lastOffer(steps: ReguaStepRow[]): Date[] | null {
  const offers = steps.filter((s) => s.offeredSlots && OFFER_ORDER.includes(s.stepCode));
  offers.sort((a, b) => +b.dueAt - +a.dueAt || OFFER_ORDER.indexOf(a.stepCode) - OFFER_ORDER.indexOf(b.stepCode));
  return offers[0]?.offeredSlots ?? null;
}

/** Fase da R04 e a última oferta de 3 horários da instância (a escolha 1/2/3 lê dali, SUP-24). */
export async function r04Offer(repo: Pick<ReguaRepository, 'listSteps' | 'signalKinds'>, instance: ReguaInstanceRow): Promise<{ phase: r04.R04Phase; slots: Date[] | null }> {
  const steps = await repo.listSteps(instance.id);
  const validateOpened = (await repo.signalKinds(instance.id)).includes('VALIDATE_SHIFTS');
  return { phase: r04Phase(instance, steps, validateOpened), slots: lastOffer(steps) };
}

/** null = o evento não tem o que fazer (ex.: escolha de horário sem oferta gravada). */
export async function eventPlan(d: ReguaDeps, instance: ReguaInstanceRow, ev: ReguaEvent): Promise<Plan | null> {
  const now = d.clock.now();
  const f = await d.facts.contextFacts(instance.workerId, instance.jobPostingId);
  const steps = await d.repo.listSteps(instance.id);
  const step = (code: StepCode): ReguaStepRow | undefined => steps.find((s) => s.stepCode === code);
  switch (ev.regua) {
    case 'R01_INVITE':
      return r01.on(ev.event, {
        fired: steps.filter((s) => s.status === 'QUEUED' || s.status === 'SKIPPED').map((s) => s.stepCode),
        declined: !!step('R'),
        ended: !!instance.endedAt,
      }, { now, tz: f.tz, workerId: instance.workerId, jobPostingId: instance.jobPostingId ?? '', priority: f.priority });
    case 'R02_PENDING_PROFILE':
      return r02.on(ev.event, {
        t3DueAt: step('T3')?.dueAt ?? now,
        fDueAt: steps.find((s) => s.stepCode === 'F' && s.status === 'SCHEDULED')?.dueAt ?? null,
      }, { now, tz: f.tz });
    case 'R03_PRESCREENING':
      return r03.on(ev.event, { completed: !!step('OK') }, await r03Ctx(d, instance, now, f.tz, f.pendingItem));
    case 'R04_ENCUADRE': {
      const validateOpened = (await d.repo.signalKinds(instance.id)).includes('VALIDATE_SHIFTS');
      const state: r04.R04State = {
        phase: r04Phase(instance, steps, validateOpened), slotReoffered: !!step('S2_RE'), noShowRescheduled: !!step('S4B'),
      };
      let event: r04.R04Event;
      if (ev.event.type === 'SLOT_PICKED') {
        const startsAt = lastOffer(steps)?.[ev.event.choice - 1];
        if (!startsAt) return null;
        event = { type: 'SLOT_CHOSEN', startsAt };
      } else event = ev.event;
      return r04.on(event, state, { now, tz: f.tz, hasRecruiterCalendar: f.hasRecruiterCalendar });
    }
  }
}

/** O passo `code` da régua saiu (enviado, pulado ou timer vencido): o evento que a máquina espera, se houver. */
export function stepFiredEvent(regua: ReguaKind, code: StepCode): ReguaEvent | null {
  switch (regua) {
    case 'R01_INVITE': return { regua, event: { type: 'STEP_FIRED', step: code } };
    case 'R02_PENDING_PROFILE':
      return code === 'T3' ? { regua, event: { type: 'T3_DUE' } } : code === 'F' ? { regua, event: { type: 'F_SENT' } } : null;
    case 'R03_PRESCREENING': return { regua, event: { type: 'STEP_FIRED', stepCode: code } };
    case 'R04_ENCUADRE': return { regua, event: { type: 'STEP_FIRED', stepCode: code } };
  }
}

/** Ordem: cancela (banco, depois as tasks) → agenda → sinal → fim. Passo que nasceu SKIPPED ou já saiu não ganha task. */
export async function applyPlan(d: ReguaDeps, instance: ReguaInstanceRow, plan: Plan): Promise<void> {
  const now = d.clock.now();
  if (plan.cancel.length) {
    const pending = (await d.repo.listSteps(instance.id)).filter((s) => s.status === 'SCHEDULED' && plan.cancel.includes(s.stepCode));
    await d.repo.cancelSteps(instance.id, plan.cancel);
    for (const s of pending) await d.scheduler.cancel(s.id, s.dueAt);
  }
  if (plan.schedule.length) {
    for (const row of await d.repo.scheduleSteps(instance.id, plan.schedule)) {
      if (row.status === 'SCHEDULED') await d.scheduler.schedule(row.id, row.dueAt);
    }
  }
  if (plan.signal) await d.repo.openSignal(instance.id, plan.signal.kind, now);
  if (plan.end) await d.repo.endInstance(instance.id, plan.end, now);
}
