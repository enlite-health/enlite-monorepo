import type { PrescreeningHistoryTurn, PrescreeningIntent, PrescreeningQuestion, PrescreeningSessionView } from '@domain/entities/PrescreeningSession';

export type ChatItem =
  | { key: string; kind: 'luz'; text: string }
  | { key: string; kind: 'answer'; text: string }
  | { key: string; kind: 'deviation'; text: string };

type Deviation = Exclude<PrescreeningIntent, 'ANSWER'>;

/** What the worker said and what the service answered for ONE deviation. Memory only, never persisted (DF-38, DF-47). */
export interface LocalDeviation { text: string; speech: string | null }
/** A crisis message: nothing is recorded by the service, so it is placed after the last recorded turn (`after` = its seq, 0 = none). */
export interface LocalCrisis { after: number; text: string }

// Fixed safe phrase when the service sends `speech: null` (DF-46). NOT_UNDERSTOOD and REPEAT have none: only connector + question.
const SAFE_KEY: Partial<Record<Deviation, string>> = { OFF_TOPIC: 'offTopic', HINT: 'hint', CHANGE_PREVIOUS: 'changePrevious', GREETING: 'greeting' };
// Connector the CODE glues before the exact question (DF-45, contract table). CHANGE_PREVIOUS has none: the reopened question follows.
const FOLLOW_KEY: Partial<Record<Deviation, string>> = { OFF_TOPIC: 'offTopic', HINT: 'hint', NOT_UNDERSTOOD: 'notUnderstood', REPEAT: 'repeat', GREETING: 'offTopic' };

/** First letter in lower case, keeping a leading "¿" (the service builds the same text). */
const lowerFirst = (s: string) => s.replace(/^(¿?)(.)/su, (_, mark: string, c: string) => mark + c.toLowerCase());

type Say = (turn: PrescreeningHistoryTurn, kind: string, vars: Record<string, unknown>) => string;

/**
 * Pure: the same history always yields the same items.
 * A deviation turn WITH local text yields the worker's bubble and ONE Luz bubble: the service's `speech` (or the fixed safe phrase
 * when it is null) + connector + the exact pending question. The web never writes a deviation speech itself.
 * The text of a deviation and its speech are never stored (DF-38, DF-47), so after a reload a deviation turn emits nothing (the pending
 * question is already on screen), except CHANGE_PREVIOUS, which reopens a question and so shows it, bare.
 */
export function buildChatTimeline(
  view: PrescreeningSessionView,
  t: (key: string, o?: Record<string, unknown>) => string,
  o: { firstName: string | null; localDeviations: ReadonlyMap<number, LocalDeviation>; crises?: readonly LocalCrisis[] },
): ChatItem[] {
  const items: ChatItem[] = [];
  let askedId: string | null = null; // question carried by the last bubble when it is a Luz one; null after any other bubble
  const luz = (key: string, text: string, qid: string | null = null) => {
    if (qid !== null && qid === askedId) return; // never two Luz bubbles in a row with the same question
    items.push({ key, kind: 'luz', text });
    askedId = qid;
  };
  const other = (item: ChatItem) => { items.push(item); askedId = null; };
  const say: Say = (turn, kind, vars) => t(`prescreening.chat.say.${kind}.v${turn.seq % 2}`, vars);
  const deviationBubble = (intent: Deviation, speech: string | null, q: PrescreeningQuestion) => {
    const safe = SAFE_KEY[intent];
    const follow = FOLLOW_KEY[intent];
    // Lower case only inside the connector's sentence (it ends in ":" or ","); after a full stop the question keeps the bank's initial.
    const question = follow ? t(`prescreening.chat.say.follow.${follow}`, { q: lowerFirst(q.text) }) : q.text;
    return [speech?.trim() || (safe ? t(`prescreening.chat.say.safe.${safe}`) : ''), question]
      .filter(Boolean).join(' ');
  };
  // Pending validation by Marcel and legal (spec 114, DF-53): the crisis text and the phone numbers in prescreening.chat.crisis (es, pt-BR).
  const crises = (after: number) => (o.crises ?? []).forEach((c, i) => {
    if (c.after !== after) return;
    other({ key: `cd-${i}`, kind: 'deviation', text: c.text });
    luz(`cl-${i}`, t('prescreening.chat.crisis'));
  });

  luz('greeting', o.firstName ? t('prescreening.chat.greeting', { name: o.firstName }) : t('prescreening.chat.greetingNoName'));
  const first: PrescreeningQuestion | null = view.history[0]?.question ?? view.activeQuestion;
  if (first) luz('q-0', first.text, first.id);
  crises(0);

  let reopened = false; // a CHANGE_PREVIOUS is waiting for its ANSWER: the return to the pending question gets a bridge
  view.history.forEach((turn: PrescreeningHistoryTurn, i) => {
    const next = view.history[i + 1]?.question ?? view.activeQuestion;
    if (turn.intent === 'ANSWER') {
      other({ key: `a-${turn.seq}`, kind: 'answer', text: turn.answerText ?? '' });
      if (next) luz(`q-${turn.seq}`, reopened ? say(turn, 'changeSaved', { next: next.text }) : next.text, next.id);
      reopened = false;
    } else {
      const local = o.localDeviations.get(turn.seq);
      const reopens = turn.intent === 'CHANGE_PREVIOUS';
      if (reopens) reopened = true;
      const q = next ?? turn.question;
      if (local) {
        other({ key: `d-${turn.seq}`, kind: 'deviation', text: local.text });
        luz(`s-${turn.seq}`, deviationBubble(turn.intent, local.speech, q), q.id);
      } else if (reopens) luz(`s-${turn.seq}`, q.text, q.id);
    }
    crises(turn.seq);
  });

  if (view.state === 'COMPLETED') luz('closing', `${t('prescreening.completed.title')} ${t('prescreening.completed.body')}`);
  return items;
}
