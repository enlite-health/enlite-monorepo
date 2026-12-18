// Resposta do prestador à régua (spec 123 DF-11/DF-12, SUP-16): acha o passo que ele respondeu, vê se aquele passo
// oferecia a resposta e entrega o evento à máquina. Só orquestra pelas portas; as regras estão nas máquinas.
import { declineReasonFrom } from '../domain/regua01Invite';
import type { DeclineReason } from '../domain/regua01Invite';
import type { StepCode } from '../domain/types';
import type { LinkActionOutcome } from './actionPorts';
import type { HandleReguaEventUseCase } from './HandleReguaEventUseCase';
import type { ReguaInstanceRow, ReguaRepository } from './ports';
import type {
  InviteDecliner, ReguaReplyInput, ReguaReplyLocator, ReguaReplyOutcome, ReguaStepRef, SlotChoice,
} from './replyPorts';

type Reply =
  | { kind: 'APPLY' | 'YES' | 'DECLINE' | 'NO_INTEREST' }
  | { kind: 'REASON'; reason: DeclineReason }
  | { kind: 'SLOT'; choice: 1 | 2 | 3 };
type Typed = { kind: 'DIGIT'; n: 1 | 2 | 3 | 4 };

// Passo (WhatsApp) cujo texto oferece cada resposta: os botões do catálogo (R01) e as listas "1 - …" (R, S2, S4b).
const OFFERED_BY: Record<Reply['kind'], StepCode[]> = {
  APPLY: ['C0', 'C_L1'], YES: ['C_L2'], DECLINE: ['C0', 'C_L1', 'C_L2'], REASON: ['R'], SLOT: ['S2', 'S2_RE', 'S4B'],
  NO_INTEREST: ['S4B'], // "Não tenho mais interesse" do reagendamento (DF-11)
};

const BUTTON_RE = /^REGUA_SLOT_([123])$/;
const fold = (t: string): string => t.normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase();
const DIGIT_RE = /^[1-4]$/;

function parse(buttonPayload: string, body: string): Reply | Typed | null {
  if (buttonPayload) {
    if (buttonPayload === 'REGUA_APPLY') return { kind: 'APPLY' };
    if (buttonPayload === 'REGUA_YES') return { kind: 'YES' };
    if (buttonPayload === 'REGUA_DECLINE') return { kind: 'DECLINE' };
    if (buttonPayload === 'REGUA_NO_INTEREST') return { kind: 'NO_INTEREST' };
    const slot = BUTTON_RE.exec(buttonPayload);
    if (slot) return { kind: 'SLOT', choice: Number(slot[1]) as 1 | 2 | 3 };
    const reason = buttonPayload.startsWith('REGUA_REASON_') ? declineReasonFrom(buttonPayload) : null;
    return reason ? { kind: 'REASON', reason } : null;
  }
  const text = body.trim();
  return DIGIT_RE.test(text) ? { kind: 'DIGIT', n: Number(text) as 1 | 2 | 3 | 4 } : null;
}

/** O dígito só tem sentido diante do passo que lista opções; a resposta concreta sai do passo respondido. */
function resolve(r: Reply | Typed, code: StepCode): Reply | null {
  if (r.kind !== 'DIGIT') return OFFERED_BY[r.kind].includes(code) ? r : null;
  if (code === 'R') return { kind: 'REASON', reason: declineReasonFrom(String(r.n))! };
  if (OFFERED_BY.SLOT.includes(code) && r.n <= 3) return { kind: 'SLOT', choice: r.n as 1 | 2 | 3 };
  return null;
}

export type HandleReguaReplyDeps = {
  repo: Pick<ReguaRepository, 'getInstance' | 'getStep'>;
  locator: ReguaReplyLocator;
  events: Pick<HandleReguaEventUseCase, 'execute'>;
  decliner: InviteDecliner;
  slots?: SlotChoice;
};

export class HandleReguaReplyUseCase {
  constructor(private readonly deps: HandleReguaReplyDeps) {}

  async execute(input: ReguaReplyInput): Promise<ReguaReplyOutcome> {
    const parsed = parse(input.buttonPayload, input.body);
    if (!parsed && (input.buttonPayload || !input.body.trim())) return 'NOT_MINE';
    // Sem payload, o texto pode ser o TÍTULO de um botão (o Chatwoot só entrega texto): casa com os botões do passo respondido.
    const hit = parsed ? await this.locate(input, (ref) => resolve(parsed, ref.stepCode)) : await this.locate(input, (ref) => this.byTitle(ref, input.body));
    if (!hit) return 'NOT_MINE';
    const instance = await this.deps.repo.getInstance(hit.ref.instanceId);
    if (!instance) return 'NOT_MINE';
    const { reply } = hit;
    switch (reply.kind) {
      case 'APPLY':
      case 'YES': // o mesmo efeito: o link da vaga (C_L2_YES); candidatar de verdade é do `application.created`
        if (!instance.endedAt) await this.event(instance, { type: 'YES' });
        return 'CONSUMED';
      case 'DECLINE':
        await this.decline(instance);
        return 'CONSUMED';
      case 'NO_INTEREST':
        if (!instance.endedAt) await this.noInterest(instance);
        return 'CONSUMED';
      case 'REASON': // chega depois da R: a instância já pode ter fechado, e o motivo grava mesmo assim
        await this.event(instance, { type: 'REASON', reason: reply.reason });
        return 'CONSUMED';
      case 'SLOT':
        if (!this.deps.slots) return 'NOT_MINE';
        if (!instance.endedAt) await this.deps.slots.pick(instance, reply.choice);
        return 'CONSUMED';
    }
  }

  /** Link "declinar" do e-mail (DF-21): o mesmo efeito do botão. */
  async declineByStep(stepId: string): Promise<LinkActionOutcome> {
    const step = await this.deps.repo.getStep(stepId);
    const instance = step && (await this.deps.repo.getInstance(step.instanceId));
    if (step && instance && instance.regua === 'R04_ENCUADRE' && step.stepCode === 'S4B') return (await this.noInterest(instance)) ? 'DONE' : 'ALREADY'; // link do e-mail do S4b
    if (!instance || instance.regua !== 'R01_INVITE') return 'GONE';
    return (await this.decline(instance)) ? 'DONE' : 'ALREADY';
  }

  /** Link "agendar" do e-mail (DF-21): o mesmo efeito do botão/dígito. ALREADY = não havia mais o que escolher (2º POST). */
  async slotByStep(stepId: string, choice: 1 | 2 | 3): Promise<LinkActionOutcome> {
    const step = await this.deps.repo.getStep(stepId);
    const instance = step && (await this.deps.repo.getInstance(step.instanceId));
    if (!instance || instance.regua !== 'R04_ENCUADRE' || !this.deps.slots) return instance ? 'UNAVAILABLE' : 'GONE';
    if (instance.endedAt) return 'ALREADY';
    const out = await this.deps.slots.pickOrReoffer(instance, choice);
    return out === 'NOTHING' ? 'ALREADY' : out;
  }

  /** SID primeiro (DF-11); sem SID ou sem casar, a instância aberta mais recente do telefone que oferece aquela resposta. */
  private async locate(
    input: ReguaReplyInput, replyAt: (ref: ReguaStepRef) => Reply | null | Promise<Reply | null>,
  ): Promise<{ ref: ReguaStepRef; reply: Reply } | null> {
    const bySid = input.originalSid ? await this.deps.locator.bySid(input.originalSid) : null;
    for (const ref of bySid ? [bySid] : await this.deps.locator.awaitingByPhone(input.phone)) {
      const reply = await replyAt(ref);
      if (reply) return { ref, reply };
    }
    return null;
  }

  /** Título → payload pelos botões com que o passo saiu; o payload segue o mesmo caminho de um toque no botão. */
  private async byTitle(ref: ReguaStepRef, body: string): Promise<Reply | null> {
    const title = fold(body);
    const button = (await this.deps.locator.buttonsOf(ref.stepId)).find((b) => fold(b.label) === title);
    const parsed = button ? parse(button.payload, '') : null;
    return parsed && resolve(parsed, ref.stepCode);
  }

  /** true = declinou agora. A R só é agendada depois de a candidatura ir a REJECTED. */
  private async decline(instance: ReguaInstanceRow): Promise<boolean> {
    if (instance.endedAt || !instance.jobPostingId) return false;
    if ((await this.deps.decliner.decline(instance.workerId, instance.jobPostingId)) === 'NOT_INVITED') return false;
    await this.event(instance, { type: 'DECLINED' });
    return true;
  }

  /** S4b: a R04 encerra sem nova oferta (a máquina só aceita na fase de no-show); a candidatura não muda. true = encerrou agora. */
  private async noInterest(instance: ReguaInstanceRow): Promise<boolean> {
    if (instance.endedAt) return false;
    await this.deps.events.execute({ regua: 'R04_ENCUADRE', workerId: instance.workerId, jobPostingId: instance.jobPostingId, event: { type: 'NO_INTEREST' } });
    return !!(await this.deps.repo.getInstance(instance.id))?.endedAt; // fora da fase de no-show a máquina não faz nada
  }

  private async event(instance: ReguaInstanceRow, event: { type: 'YES' } | { type: 'DECLINED' } | { type: 'REASON'; reason: DeclineReason }): Promise<void> {
    await this.deps.events.execute({ regua: 'R01_INVITE', workerId: instance.workerId, jobPostingId: instance.jobPostingId, event });
  }
}
