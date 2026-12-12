import { formatCalendarDate, formatInstant, getInstantParts } from '@presentation/utils/dateTimeFormat';
import type { PrescreeningHistoryTurn, PrescreeningIntent, PrescreeningQuestion, PrescreeningSessionView } from '@domain/entities/PrescreeningSession';

/** `at`: ISO of the turn that produced the bubble; for a bubble with no turn, the moment it appeared in THIS visit, else null (DF-5). `open`: the pending question (DF-8). */
export type ChatItem = { key: string; kind: 'luz' | 'answer' | 'deviation'; text: string; at: string | null; open: boolean };
export type DayMark = { key: string; label: string; beforeKey: string };

type Deviation = Exclude<PrescreeningIntent, 'ANSWER'>;

/** What the worker said and what the service answered for ONE deviation. Memory only, never persisted (DF-38, DF-47). */
export interface LocalDeviation { text: string; speech: string | null }
/** A crisis message: nothing is recorded by the service, so it is placed after the last recorded turn (`after` = its seq, 0 = none). */
export interface LocalCrisis { after: number; text: string }

// Fixed safe phrase when the service sends `speech: null` (DF-46). NOT_UNDERSTOOD and REPEAT have none: only connector + question.
const SAFE_KEY: Partial<Record<Deviation, string>> = { OFF_TOPIC: 'offTopic', HINT: 'hint', CHANGE_PREVIOUS: 'changePrevious' };
// Connector the CODE glues before the exact question (DF-45, contract table). CHANGE_PREVIOUS has none: the reopened question follows.
const FOLLOW_KEY: Partial<Record<Deviation, string>> = { OFF_TOPIC: 'offTopic', HINT: 'hint', NOT_UNDERSTOOD: 'notUnderstood', REPEAT: 'repeat', NO_ANSWER: 'noAnswer' };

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
  o: { firstName: string | null; localDeviations: ReadonlyMap<number, LocalDeviation>; crises?: readonly LocalCrisis[]; appearedAt?: string | null },
): ChatItem[] {
  const items: ChatItem[] = [];
  let askedId: string | null = null; // question carried by the last bubble when it is a Luz one; null after any other bubble
  const noTurnAt = o.appearedAt ?? null; // bubbles with no turn (greeting, first question, crisis, closing)
  const luz = (key: string, text: string, qid: string | null = null, at: string | null = noTurnAt) => {
    if (qid !== null && qid === askedId) return; // never two Luz bubbles in a row with the same question
    items.push({ key, kind: 'luz', text, at, open: false });
    askedId = qid;
  };
  const other = (item: Omit<ChatItem, 'at' | 'open'> & { at?: string | null }) => { items.push({ at: noTurnAt, ...item, open: false }); askedId = null; };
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
      other({ key: `a-${turn.seq}`, kind: 'answer', text: turn.answerText ?? '', at: turn.at });
      if (next) luz(`q-${turn.seq}`, reopened ? say(turn, 'changeSaved', { next: next.text }) : next.text, next.id, turn.at);
      reopened = false;
    } else {
      const local = o.localDeviations.get(turn.seq);
      const reopens = turn.intent === 'CHANGE_PREVIOUS';
      if (reopens) reopened = true;
      const q = next ?? turn.question;
      if (local) {
        other({ key: `d-${turn.seq}`, kind: 'deviation', text: local.text, at: turn.at });
        luz(`s-${turn.seq}`, deviationBubble(turn.intent, local.speech, q), q.id, turn.at);
      } else if (reopens) luz(`s-${turn.seq}`, q.text, q.id, turn.at);
    }
    crises(turn.seq);
  });

  if (view.state === 'COMPLETED') luz('closing', `${t('prescreening.completed.title')} ${t('prescreening.completed.body')}`);
  if (view.state !== 'COMPLETED') {
    const last = items.map((i) => i.kind).lastIndexOf('luz');
    if (last >= 0) items[last].open = true;
  }
  return items;
}

/** Calendar day (YYYY-MM-DD) of an instant in the operation zone (-03), the same one the time is shown in. */
const dayOf = (d: Date) => { const p = getInstantParts(d)!; return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`; };

/** "HH:mm" 24h, operation zone (-03); null stays null. */
export function formatTime(at: string | null, locale: string): string | null {
  return at === null ? null : formatInstant(at, { hour: '2-digit', minute: '2-digit' }, locale);
}

/** One separator before the first item of each day (operation zone). An item with no time inherits the day of the previous timed one (leading ones, of the first timed); none timed, no separator. */
export function groupByDay(items: ChatItem[], now: Date, t: (key: string) => string, locale: string): DayMark[] {
  const marks: DayMark[] = [];
  const today = dayOf(now);
  const yesterday = dayOf(new Date(now.getTime() - 86_400_000)); // shortcut: 24h back, valid while the zone has no DST (Argentina has none)
  let at = items.find((i) => i.at !== null)?.at ?? null;
  let current: string | null = null;
  for (const item of items) {
    at = item.at ?? at;
    if (at === null) continue;
    const day = dayOf(new Date(at));
    if (day === current) continue;
    current = day;
    const label = day === today ? t('prescreening.chat.day.today')
      : day === yesterday ? t('prescreening.chat.day.yesterday')
      : formatCalendarDate(day, { day: 'numeric', month: 'long' }, locale) ?? day;
    marks.push({ key: `day-${day}`, label, beforeKey: item.key });
  }
  return marks;
}

/** Keys of the Luz items that end a run of consecutive Luz bubbles: where the avatar goes (DF-9). */
export function lastOfGroup(items: ChatItem[]): string[] {
  return items.filter((i, n) => i.kind === 'luz' && items[n + 1]?.kind !== 'luz').map((i) => i.key);
}
