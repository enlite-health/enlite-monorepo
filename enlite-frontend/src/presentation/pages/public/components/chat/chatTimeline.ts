import type { PrescreeningHistoryTurn, PrescreeningIntent, PrescreeningQuestion, PrescreeningSessionView } from '@domain/entities/PrescreeningSession';

export type ChatItem =
  | { key: string; kind: 'luz'; text: string }
  | { key: string; kind: 'answer'; text: string }
  | { key: string; kind: 'deviation'; text: string };

const SAY_KEY: Record<Exclude<PrescreeningIntent, 'ANSWER'>, string> = {
  OFF_TOPIC: 'offTopic', NOT_UNDERSTOOD: 'notUnderstood', REPEAT: 'repeat', CHANGE_PREVIOUS: 'changePrevious', HINT: 'hint',
};

type Say = (turn: PrescreeningHistoryTurn, kind: string, vars: Record<string, unknown>) => string;

/**
 * Pure: the same history always yields the same items (variation = seq % 2, DF-37).
 * The text of a deviation is never stored (RF-28), so after a reload the Luz must not answer to it: a deviation turn with no
 * local text emits nothing (the pending question is already on screen), except CHANGE_PREVIOUS, which reopens a question and
 * therefore explains itself in one bubble. A deviation turn WITH local text yields one bubble: the line + the pending question.
 */
export function buildChatTimeline(
  view: PrescreeningSessionView,
  t: (key: string, o?: Record<string, unknown>) => string,
  o: { firstName: string | null; localDeviations: ReadonlyMap<number, string> },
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

  luz('greeting', o.firstName ? t('prescreening.chat.greeting', { name: o.firstName }) : t('prescreening.chat.greetingNoName'));
  const first: PrescreeningQuestion | null = view.history[0]?.question ?? view.activeQuestion;
  if (first) luz('q-0', first.text, first.id);

  let reopened = false; // a CHANGE_PREVIOUS is waiting for its ANSWER: the return to the pending question gets a bridge
  view.history.forEach((turn: PrescreeningHistoryTurn, i) => {
    const next = view.history[i + 1]?.question ?? view.activeQuestion;
    if (turn.intent === 'ANSWER') {
      other({ key: `a-${turn.seq}`, kind: 'answer', text: turn.answerText ?? '' });
      if (next) luz(`q-${turn.seq}`, reopened ? say(turn, 'changeSaved', { next: next.text }) : next.text, next.id);
      reopened = false;
      return;
    }
    const local = o.localDeviations.get(turn.seq);
    const reopens = turn.intent === 'CHANGE_PREVIOUS' && !turn.limit;
    if (reopens) reopened = true;
    if (local) other({ key: `d-${turn.seq}`, kind: 'deviation', text: local });
    else if (!reopens) return;
    const q = next ?? turn.question;
    let kind = turn.limit ? 'limit' : SAY_KEY[turn.intent];
    if (reopens && !local) kind = 'changePreviousAlone';
    if (kind === 'repeat' && (!turn.target || turn.target.id === q.id)) kind = 'repeatSame';
    luz(`s-${turn.seq}`, say(turn, kind, { next: q.text, question: turn.target?.text }), q.id);
  });

  if (view.state === 'COMPLETED') luz('closing', `${t('prescreening.completed.title')} ${t('prescreening.completed.body')}`);
  return items;
}
