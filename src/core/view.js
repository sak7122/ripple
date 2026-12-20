/**
 * What the screens show about a list of changes: the headline numbers, the
 * review tabs, the words that changed, and what the hero animation is given.
 */
import { STAGE_ORDER } from './code.js';

/** 0 for a ticket with no code, then one ring per stage its code has reached. */
const ringOf = (impact) => (impact.code ? STAGE_ORDER.indexOf(impact.code.stage) + 1 || 1 : 0);

/** Each ticket that is still flagged, once, as the impact that got furthest. */
function flaggedTickets(changes) {
  const tickets = new Map();
  for (const change of changes ?? []) {
    for (const impact of change.impacts) {
      if (impact.status === 'dismissed' || impact.status === 'resolved') continue;
      const known = tickets.get(impact.key);
      if (!known || ringOf(impact) > ringOf(known)) tickets.set(impact.key, impact);
    }
  }
  return [...tickets.values()];
}

export function countsOf(changes) {
  const tickets = flaggedTickets(changes);
  const waiting = new Set(
    (changes ?? []).flatMap((c) => c.impacts.filter((i) => i.status === 'open').map((i) => i.key)),
  );
  return {
    flagged: tickets.length,
    live: tickets.filter((i) => i.code?.stage === 'live').length,
    unmerged: tickets.filter((i) => i.code?.stage === 'review').length,
    review: waiting.size,
  };
}

export function byReview(impacts) {
  const groups = { open: [], confirmed: [], resolved: [], dismissed: [] };
  for (const impact of impacts) groups[impact.status]?.push(impact);
  return groups;
}

/** How much of one change's work has been dealt with: fixed, or ruled out. */
export function progressOf(impacts) {
  const { resolved, dismissed } = byReview(impacts);
  return { handled: resolved.length + dismissed.length, total: impacts.length };
}

// Word-by-word comparison is quadratic. A decision is a sentence or two.
const MAX_DIFF_WORDS = 400;

const wordsOf = (text) => (text ?? '').split(/\s+/).filter(Boolean);

function runs(words, changed) {
  const out = [];
  words.forEach((word, i) => {
    const last = out.at(-1);
    if (last && last.changed === changed[i]) last.text += ` ${word}`;
    else out.push({ text: word, changed: changed[i] });
  });
  return out;
}

/** Both wordings as runs of text, marked where they differ. */
export function wordDiff(before, after) {
  const a = wordsOf(before);
  const b = wordsOf(after);
  if (a.length > MAX_DIFF_WORDS || b.length > MAX_DIFF_WORDS) {
    return { before: runs(a, a.map(() => false)), after: runs(b, b.map(() => false)) };
  }
  // Longest common subsequence, filled from the end so it can be read forwards.
  const common = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      common[i][j] = a[i] === b[j] ? common[i + 1][j + 1] + 1 : Math.max(common[i + 1][j], common[i][j + 1]);
    }
  }
  const dropped = a.map(() => true);
  const added = b.map(() => true);
  for (let i = 0, j = 0; i < a.length && j < b.length;) {
    if (a[i] === b[j]) {
      dropped[i++] = false;
      added[j++] = false;
    } else if (common[i + 1][j] >= common[i][j + 1]) i++;
    else j++;
  }
  return { before: runs(a, dropped), after: runs(b, added) };
}

const MAX_PINS = 8;

/**
 * What the hero animation draws. Ticket keys and actions only: it runs in its
 * own frame and is sent this as an event, so it gets no decision or ticket text.
 */
export function heroOf(changes) {
  const tickets = flaggedTickets(changes).sort((a, b) => ringOf(b) - ringOf(a) || a.key.localeCompare(b.key));
  return {
    pins: tickets.slice(0, MAX_PINS).map((i) => ({ key: i.key, ring: ringOf(i), action: i.decision.action })),
    more: Math.max(0, tickets.length - MAX_PINS),
  };
}

const TONES = { review: 'warning', merged: 'warning', deployed: 'danger', live: 'danger' };

/** The headline on a ticket: what to do about it, until a person has said it is not affected. */
export function verdictOf(impact) {
  if (impact.status === 'dismissed') {
    return { tone: 'neutral', heading: 'Not affected', text: 'This ticket was reviewed. Nothing to do.' };
  }
  if (impact.status === 'resolved') {
    return { tone: 'success', heading: 'Resolved', text: 'This ticket has been dealt with.' };
  }
  return { tone: TONES[impact.code?.stage] ?? 'information', heading: impact.decision.action, text: impact.decision.why };
}

/**
 * How tall the animation is, in pixels. A frame cannot see how tall the page
 * around it is, so this goes by the screen, less the browser and product chrome.
 */
export function heroHeight(screenHeight) {
  if (!screenHeight) return 680;
  return Math.min(1000, Math.max(520, Math.round(screenHeight - 290)));
}
