import { adfText, adfUrls, excerpt, terms } from './text.js';
import { changedTerms } from './decisions.js';

const LIKELY = 50;
const POSSIBLE = 30;

/**
 * Scores one Jira issue against one changed decision. Returns null when there
 * is not enough evidence to bother a person with it.
 */
export function scoreIssue(change, issue, pageId) {
  const { removed, added, kept } = changedTerms(change);
  const summary = issue.fields?.summary ?? '';
  const body = adfText(issue.fields?.description);
  const text = `${summary}. ${body}`;
  const words = terms(`${text} ${(issue.fields?.labels ?? []).join(' ')}`);

  const linked = adfUrls(issue.fields?.description).some((url) =>
    new RegExp(`/pages/${pageId}(?:\\D|$)`).test(url),
  );
  const oldHits = removed.filter((t) => words.has(t.key));
  const topicHits = kept.filter((t) => words.has(t.key));
  const newHits = added.filter((t) => words.has(t.key));

  // A single shared word is coincidence. Require a link, or the dropped wording
  // in the same topic, or (for deletions and negations) strong topic overlap.
  const usesOld = oldHits.length > 0 && (topicHits.length > 0 || oldHits.length > 1);
  const sameTopic = removed.length === 0 || change.kind === 'removed' ? topicHits.length + oldHits.length >= 3 : false;
  if (!linked && !usesOld && !sameTopic) return null;

  let score = 0;
  const evidence = [];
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
  if (score < POSSIBLE) return null;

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

/** Builds the JQL that narrows Jira down to candidate open issues. */
export function candidateJql(change) {
  const { removed, kept } = changedTerms(change);
  const wanted = [...removed, ...kept]
    .map((t) => t.word.replace(/[^a-z0-9]+/g, ' ').trim())
    .filter(Boolean)
    .slice(0, 12);
  if (!wanted.length) return null;
  const clause = wanted.map((word) => `text ~ "${word}"`).join(' OR ');
  return `statusCategory != Done AND (${clause}) ORDER BY updated DESC`;
}
