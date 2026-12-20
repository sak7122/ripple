import { adfText, terms } from './text.js';

/** Finds Confluence's native decision items anywhere in a page document. */
export function extractDecisions(doc) {
  const found = [];
  const visit = (node) => {
    if (!node) return;
    if (node.type === 'decisionItem') {
      const text = adfText(node);
      if (node.attrs?.localId && text) found.push({ id: node.attrs.localId, text });
      return;
    }
    (node.content ?? []).forEach(visit);
  };
  visit(doc);
  return found;
}

/** The page with one decision worded as it is in another version of the page. */
export function withDecisionFrom(doc, source, id) {
  const find = (node) => {
    if (node.type === 'decisionItem') return node.attrs?.localId === id ? node : null;
    for (const child of node.content ?? []) {
      const found = find(child);
      if (found) return found;
    }
    return null;
  };
  const old = find(source);
  let replaced = false;
  const visit = (node) => {
    if (node.type === 'decisionItem' && node.attrs?.localId === id) {
      replaced = true;
      return { ...node, content: old.content };
    }
    return node.content ? { ...node, content: node.content.map(visit) } : node;
  };
  if (!old) return null;
  const next = visit(doc);
  return replaced ? next : null;
}

/**
 * Compares two decision lists. Added decisions are ignored: no existing work
 * can be following something that did not exist.
 */
export function diffDecisions(before, after) {
  const current = new Map(after.map((d) => [d.id, d.text]));
  const changes = [];
  for (const { id, text } of before) {
    if (!current.has(id)) {
      changes.push({ id, kind: 'removed', before: text, after: '' });
    } else if (differs(text, current.get(id))) {
      changes.push({ id, kind: 'changed', before: text, after: current.get(id) });
    }
  }
  return changes;
}

// Punctuation, case, word order and filler-word edits do not change what was decided.
function differs(a, b) {
  const signature = (text) =>
    `${[...terms(text).keys()].sort().join(' ')}|${/\b(no|not|never|without)\b|n't\b/i.test(text)}`;
  return signature(a) !== signature(b) || turnsAround(a, b);
}

// Small words that can be the whole decision when one is swapped for another.
const OPPOSED = [
  ['before', 'after'],
  ['must', 'should', 'may', 'might', 'can', 'could'],
  ['all', 'some', 'any'],
];

/** Whether `b` reverses or loosens `a` while using the same significant words. */
function turnsAround(a, b) {
  const words = (text) => new Set((text ?? '').toLowerCase().match(/[a-z]+/g) ?? []);
  const [was, is] = [words(a), words(b)];
  if (was.has('only') !== is.has('only')) return true;
  for (const group of OPPOSED) {
    // Adding or dropping one is usually style ("we should use"). Swapping is not.
    const [old, next] = [was, is].map((set) => group.filter((word) => set.has(word)).join(' '));
    if (old && next && old !== next) return true;
  }
  const source = (text) => /\bfrom\s+([a-z0-9]+)/i.exec(text ?? '')?.[1].toLowerCase();
  const [from, now] = [source(a), source(b)];
  return Boolean(from && now && from !== now);
}

/** Whether `after` says everything `before` said, and at most adds to it. */
export function onlyAdds(before, after) {
  const next = terms(after);
  const kept = [...terms(before).keys()].every((key) => next.has(key));
  const was = ruledOut(before);
  return kept && !turnsAround(before, after) && [...ruledOut(after)].every((key) => was.has(key));
}

const NEGATED = /\b(?:not|never|no longer|instead of|rather than|stop using|without|don['’]t|doesn['’]t|won['’]t)\b([^,.;:!?]*)/gi;

/** The words a decision rules out: "not Redis", "instead of Redis", "never store carts in Redis". */
function ruledOut(text) {
  const keys = new Set();
  for (const match of (text ?? '').matchAll(NEGATED)) {
    // What follows "for" or "until" is the circumstance, not the thing ruled out.
    const clause = match[1].split(/\b(?:for|when|until|unless|but)\b/i)[0];
    for (const key of terms(clause).keys()) keys.add(key);
  }
  return keys;
}

/** Splits a change into the words that were dropped, introduced and kept. */
export function changedTerms({ before, after }) {
  const old = terms(before);
  const next = terms(after);
  // "Do not use Redis" drops Redis, although the word is still on the page.
  const was = ruledOut(before);
  for (const key of ruledOut(after)) if (!was.has(key)) next.delete(key);
  const pick = (source, other, present) =>
    [...source].filter(([key]) => other.has(key) === present).map(([key, word]) => ({ key, word }));
  return {
    removed: pick(old, next, false),
    added: pick(next, old, false),
    kept: pick(old, next, true),
  };
}
