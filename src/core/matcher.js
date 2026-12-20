import { adfText, adfUrls, excerpt, terms } from './text.js';
import { changedTerms } from './decisions.js';
import { codeLink } from './code.js';

const LIKELY = 50;
const POSSIBLE = 30;
const CODE_SCORE = { direct: 70, downstream: 55 };

// Technologies whose names are also ordinary English words.
const EVERYDAY = new Set(['rest', 'soap', 'acid', 'lamp', 'spa']);

/** When a decision says REST, "the rest of the docs" in a ticket is not a mention of it. */
function mentions(term, before, text) {
  if (!EVERYDAY.has(term.key)) return true;
  const acronym = new RegExp(`\\b${term.word.toUpperCase()}\\b`);
  if (!acronym.test(before)) return true;
  return acronym.test(text) || new RegExp(`\\b${term.word}\\s+(?:apis?|endpoints?)\\b`, 'i').test(text);
}

/**
 * Scores one Jira issue against one changed decision. Returns null when there
 * is not enough evidence to bother a person with it.
 */
export function scoreIssue(change, issue, pageId) {
  return assess(change, issue, pageId, false);
}

/**
 * Why an issue that is already flagged matches, for showing to someone who can read
 * the decision. The lines quote words from the decision, so they are never stored.
 */
export function evidenceFor(change, issue, pageId) {
  return assess(change, issue, pageId, true).evidence;
}

function assess(change, issue, pageId, flagged) {
  const { removed, added, kept } = changedTerms(change);
  const link = codeLink(change, issue.properties?.['ripple-code']);
  // Finished work only matters if it left code behind.
  if (!flagged && issue.fields?.status?.statusCategory?.key === 'done' && !link && !issue.shipped) return null;

  const summary = issue.fields?.summary ?? '';
  const body = adfText(issue.fields?.description);
  const text = `${summary}. ${body}`;
  const words = terms(`${text} ${(issue.fields?.labels ?? []).join(' ')}`);

  const linked = adfUrls(issue.fields?.description).some((url) =>
    new RegExp(`/pages/${pageId}(?:\\D|$)`).test(url),
  );
  const oldHits = removed.filter((t) => words.has(t.key) && mentions(t, change.before, text));
  const topicHits = kept.filter((t) => words.has(t.key));
  const newHits = added.filter((t) => words.has(t.key));

  // A single shared word is coincidence. Require a link, or the dropped wording
  // in the same topic, or (for deletions and negations) strong topic overlap.
  const usesOld = oldHits.length > 0 && (topicHits.length > 0 || oldHits.length > 1);
  const sameTopic = removed.length === 0 || change.kind === 'removed' ? topicHits.length + oldHits.length >= 3 : false;
  if (!flagged && !link && !linked && !usesOld && !sameTopic) return null;

  let score = 0;
  const evidence = [];
  if (link) {
    score += CODE_SCORE[link.kind];
    evidence.push(`Code: ${link.path.join(' → ')} (${link.files.slice(0, 2).join(', ')})`);
  }
  if (linked) {
    score += 50;
    evidence.push('Links to the decision page');
  }
  if (oldHits.length) {
    score += Math.min(oldHits.length * 30, 60);
    for (const hit of oldHits.slice(0, 3)) {
      evidence.push(`Still says "${hit.word}": ${excerpt(text, hit.word) || 'in labels'}`);
    }
  }
  if (topicHits.length) {
    score += Math.min(topicHits.length * 10, 40);
    evidence.push(`Same topic: ${topicHits.slice(0, 5).map((t) => t.word).join(', ')}`);
  }
  if (newHits.length) {
    score -= 20;
    evidence.push(`Already mentions the new wording: ${newHits.map((t) => t.word).join(', ')}`);
  }
  if (!flagged && score < POSSIBLE) return null;

  return {
    key: issue.key,
    summary,
    issueStatus: issue.fields?.status?.name ?? '',
    score: Math.min(score, 100),
    level: score >= LIKELY ? 'likely' : 'possible',
    evidence,
  };
}

export function rankImpacts(change, issues, pageId, limit = 40) {
  return issues
    .map((issue) => scoreIssue(change, issue, pageId))
    .filter(Boolean)
    .sort((a, b) => b.score - a.score || a.key.localeCompare(b.key))
    .slice(0, limit);
}

const searchable = (list) =>
  list
    .map((t) => t.word.replace(/[^a-z0-9]+/g, ' ').trim())
    .filter(Boolean)
    .slice(0, 12);

/**
 * Builds the JQL that narrows Jira down to candidate issues. `open` is work not
 * finished yet, found by its words. `shipped` is finished work with a pull request.
 * `code` is work in any state whose reported code uses something the change drops.
 */
export function candidateQueries(change) {
  const { removed, kept } = changedTerms(change);
  const wanted = searchable([...removed, ...kept]);
  if (!wanted.length) return null;
  const anyOf = (words) => words.map((word) => `text ~ "${word}"`).join(' OR ');
  const clause = anyOf(wanted);
  const dropped = searchable(removed);
  return {
    // A search returns a limited number of issues. Asked for on their own, the ones naming
    // what was dropped cannot be crowded out by issues that only share a common word.
    named: dropped.length && dropped.length < wanted.length
      ? `statusCategory != Done AND (${anyOf(dropped)}) ORDER BY updated DESC`
      : null,
    open: `statusCategory != Done AND (${clause}) ORDER BY updated DESC`,
    shipped: `statusCategory = Done AND development[pullrequests].all > 0 AND (${clause}) ORDER BY updated DESC`,
    code: dropped.length ? `rippleUses in (${dropped.map((word) => `"${word}"`).join(', ')})` : null,
  };
}
