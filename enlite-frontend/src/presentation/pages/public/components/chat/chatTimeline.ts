import type { PrescreeningHistoryTurn, PrescreeningIntent, PrescreeningSessionView } from '@domain/entities/PrescreeningSession';

export type ChatItem =
  | { key: string; kind: 'luz'; text: string }
  | { key: string; kind: 'answer'; text: string }
  | { key: string; kind: 'deviation'; text: string };

const SAY_KEY: Record<Exclude<PrescreeningIntent, 'ANSWER'>, string> = {
  OFF_TOPIC: 'offTopic', NOT_UNDERSTOOD: 'notUnderstood', REPEAT: 'repeat', CHANGE_PREVIOUS: 'changePrevious', HINT: 'hint',
};

/** Pure: the same history always yields the same items (variation = seq % 2, DF-37). */
export function buildChatTimeline(
  view: PrescreeningSessionView,
  t: (key: string, o?: Record<string, unknown>) => string,
  o: { firstName: string | null; localDeviations: ReadonlyMap<number, string> },
): ChatItem[] {
  const items: ChatItem[] = [];
  const luz = (key: string, text: string) => items.push({ key, kind: 'luz', text });
  luz('greeting', o.firstName ? t('prescreening.chat.greeting', { name: o.firstName }) : t('prescreening.chat.greetingNoName'));
  const first = view.history[0]?.question ?? view.activeQuestion;
  if (first) luz('q-0', first.text);

  view.history.forEach((turn: PrescreeningHistoryTurn, i) => {
    if (turn.intent === 'ANSWER') {
      items.push({ key: `a-${turn.seq}`, kind: 'answer', text: turn.answerText ?? '' });
    } else {
      const local = o.localDeviations.get(turn.seq);
      if (local) items.push({ key: `d-${turn.seq}`, kind: 'deviation', text: local });
      const say = turn.limit ? 'limit' : SAY_KEY[turn.intent];
      luz(`s-${turn.seq}`, t(`prescreening.chat.say.${say}.v${turn.seq % 2}`, { question: turn.target?.text }));
    }
    const next = view.history[i + 1]?.question ?? view.activeQuestion;
    if (next) luz(`q-${turn.seq}`, next.text);
  });

  if (view.state === 'COMPLETED') luz('closing', `${t('prescreening.completed.title')} ${t('prescreening.completed.body')}`);
  return items;
}
