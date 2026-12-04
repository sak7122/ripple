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

// Punctuation, case and filler-word edits do not change what was decided.
function differs(a, b) {
  const signature = (text) =>
    `${[...terms(text).keys()].sort().join(' ')}|${/\b(no|not|never|without)\b|n't\b/i.test(text)}`;
  return signature(a) !== signature(b);
}

/** Splits a change into the words that were dropped, introduced and kept. */
export function changedTerms({ before, after }) {
  const old = terms(before);
  const next = terms(after);
  const pick = (source, other, present) =>
    [...source].filter(([key]) => other.has(key) === present).map(([key, word]) => ({ key, word }));
  return {
    removed: pick(old, next, false),
    added: pick(next, old, false),
    kept: pick(old, next, true),
  };
}
