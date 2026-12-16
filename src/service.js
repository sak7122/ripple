import { createHash } from 'node:crypto';
import { diffDecisions, extractDecisions, withDecisionFrom } from './core/decisions.js';
import { codeLink } from './core/code.js';
import { candidateQueries, rankImpacts } from './core/matcher.js';
import { decide as decideAction } from './core/verdict.js';

const MAX_ENTRIES_PER_ISSUE = 10;
const ISSUE_KEY = /^[A-Z][A-Z0-9_]*-\d+$/;

const fingerprint = (text) => createHash('sha256').update(text).digest('hex').slice(0, 16);

/**
 * Application logic. Atlassian APIs and storage are injected so that this file
 * can be tested without Forge.
 *
 * Forge storage may be separate for Jira and Confluence, so impacts live on the Jira
 * issues themselves, where both can read them. Only references are stored there:
 * decision text is read from Confluence as the person looking at it.
 */
export function createService({ api, store, demoPages = [], now = () => new Date().toISOString(), log = console.warn }) {
  /** Compares a page with the last version Ripple saw and records the impact. */
  async function analyzePage(pageId) {
    const page = await api.getPage(pageId);
    const snapshot = await store.getSnapshot(pageId);
    if (snapshot && snapshot.version >= page.version) return [];

    // First sighting: the previous version is the baseline.
    const baseVersion = snapshot?.version ?? page.version - 1;
    let before = snapshot?.decisions;
    if (!before) before = baseVersion > 0 ? extractDecisions((await api.getPage(pageId, baseVersion)).doc) : [];
    const after = extractDecisions(page.doc);
    const sample = await store.getSample(pageId);
    const recorded = [];

    for (const diff of diffDecisions(before, after)) {
      const issues = await candidates(diff, sample);
      const change = {
        changeId: `${pageId}-${diff.id}-${page.version}`,
        pageId,
        decisionId: diff.id,
        baseVersion,
        version: page.version,
        mark: fingerprint(diff.after),
        detectedAt: now(),
      };
      const impacts = rankImpacts(diff, issues, pageId);
      await record(change, impacts);
      recorded.push({ ...change, impacts });
    }

    // Saved last, so a failure above is retried on the next page update.
    await store.saveSnapshot(pageId, { version: page.version, decisions: after });
    return recorded;
  }

  /**
   * Issues that might be affected by a change. A sample page may only ever
   * affect the issues the sample button made, never real work on the site. The
   * project clause keeps those issues within the search limit on a busy site.
   */
  async function candidates(diff, sample) {
    const jql = candidateQueries(diff);
    if (!jql) return [];
    if (!sample) return search(jql);
    if (!sample.issueKeys.length) return [];
    const issues = await api.searchIssues(`project = "${sample.projectKey}" AND ${jql.open}`);
    return issues.filter((issue) => sample.issueKeys.includes(issue.key));
  }

  async function search(jql) {
    const found = new Map();
    const add = (issues, extra) => {
      for (const issue of issues) found.set(issue.key, { ...found.get(issue.key), ...issue, ...extra });
    };
    add(await api.searchIssues(jql.open));
    // Both need something a site may not have: code reports, or development data.
    const extras = [[jql.code, {}], [jql.shipped, { shipped: true }]];
    for (const [query, extra] of extras) {
      if (!query) continue;
      try {
        add(await api.searchIssues(query), extra);
      } catch (error) {
        log(`Skipped a candidate search: ${error.message}`);
      }
    }
    return [...found.values()];
  }

  /** Writes a change to the affected issues and clears what it replaces. */
  async function record(change, impacts) {
    const { pageId, decisionId } = change;
    const found = new Map(impacts.map((i) => [i.key, i]));
    const previous = [...((await store.getImpacted(pageId, decisionId)) ?? []), ...(await api.taggedIssues(pageId))];
    const keys = [...new Set([...found.keys(), ...previous])];
    // Remembered first, so a half-finished run can still be cleaned up.
    await store.saveImpacted(pageId, decisionId, keys);

    for (const key of keys) {
      const entries = await api.readImpacts(key);
      const same = (e) => e.pageId === pageId && e.decisionId === decisionId;
      const old = entries.find(same);
      // Already recorded for this wording: keep any verdict a person has given.
      if (old?.mark === change.mark) continue;
      const impact = found.get(key);
      if (!old && !impact) continue;
      const rest = entries.filter((e) => !same(e));
      if (impact) {
        const { level, score, evidence } = impact;
        rest.unshift({ ...change, level, score, evidence, status: 'open' });
      }
      await api.writeImpacts(key, rest.slice(0, MAX_ENTRIES_PER_ISSUE));
    }
    await store.saveImpacted(pageId, decisionId, [...found.keys()]);
  }

  /** Reads page and decision text as the viewer. Null if they may not see it. */
  function pageReader() {
    const cache = new Map();
    const read = (id, version) => {
      const key = `${id}@${version ?? 'current'}`;
      if (!cache.has(key)) cache.set(key, api.userPage(id, version));
      return cache.get(key);
    };
    return async ({ pageId, decisionId, baseVersion, version }) => {
      const current = await read(pageId);
      // Confluence still returns a page by ID after it has been moved to the trash.
      if (!current || current.status === 'trashed') return null;
      const [old, next] = await Promise.all([read(pageId, baseVersion), read(pageId, version)]);
      if (!old || !next) return null;
      const find = (page) => extractDecisions(page.doc).find((d) => d.id === decisionId)?.text;
      const before = find(old);
      if (!before) return null;
      const after = find(next) ?? '';
      return { pageTitle: current.title, pageUrl: current.url, before, after, kind: after ? 'changed' : 'removed' };
    };
  }

  /** Lists changes with their affected issues, using only the viewer's access. */
  async function listForViewer({ issueKey, pageId } = {}) {
    const issues = issueKey
      ? [await api.userIssue(issueKey)].filter(Boolean)
      : await api.userImpactedIssues(pageId);
    const changes = new Map();
    for (const issue of issues) {
      for (const entry of issue.entries) {
        if (pageId && entry.pageId !== pageId) continue;
        const id = `${entry.changeId}@${entry.baseVersion}`;
        if (!changes.has(id)) changes.set(id, { entry, impacts: [] });
        const { level, score, evidence, status } = entry;
        changes.get(id).impacts.push({
          key: issue.key, id: issue.id, summary: issue.summary, issueStatus: issue.issueStatus, level, score, evidence, status,
          context: issue.code,
        });
      }
    }

    const describe = pageReader();
    const listed = await Promise.all(
      [...changes.values()].map(async ({ entry, impacts }) => {
        const details = await describe(entry);
        if (!details) return null;
        impacts.sort((a, b) => b.score - a.score || a.key.localeCompare(b.key));
        const { changeId, pageId: id, version, detectedAt } = entry;
        // Worked out on reading, so it follows the code as it moves on.
        const decided = impacts.map(({ context, ...impact }) => ({ ...impact, ...judge(details, context) }));
        return { id: changeId, pageId: id, version, detectedAt, resettable: demoPages.includes(id), ...details, impacts: decided };
      }),
    );
    return listed.filter(Boolean).sort((a, b) => b.detectedAt.localeCompare(a.detectedAt));
  }

  function judge(change, context) {
    const link = codeLink(change, context);
    if (!link) return { code: null, decision: decideAction(null) };
    const { stage, environment } = context;
    return { code: { ...link, stage, environment }, decision: decideAction(link, stage) };
  }

  /** Records a person's verdict, as that person. Confirming also comments. */
  async function decide({ changeId, issueKey, verdict }) {
    if (verdict !== 'confirmed' && verdict !== 'dismissed') throw new Error('Unknown verdict');
    if (!ISSUE_KEY.test(issueKey ?? '')) throw new Error('Unknown issue');
    const issue = await api.userIssue(issueKey);
    if (!issue) throw new Error('You do not have access to this');
    const entry = issue.entries.find((e) => e.changeId === changeId);
    if (!entry) throw new Error('This decision has changed again. Reload to see the latest.');
    const details = await pageReader()(entry);
    if (!details) throw new Error('You do not have access to this');
    if (entry.status !== 'open') return entry;

    const withStatus = (status, extra) => issue.entries.map((e) => (e === entry ? { ...e, ...extra, status } : e));
    // Saved before commenting, so a refused save can never lead to repeat comments.
    await api.userWriteImpacts(issueKey, withStatus(verdict));
    if (verdict === 'confirmed') {
      let commentId;
      try {
        commentId = await api.addComment(issueKey, { ...details, decision: judge(details, issue.code).decision });
      } catch (error) {
        await api.userWriteImpacts(issueKey, withStatus('open'));
        throw error;
      }
      // Remembered so a demo reset can take the comment away again.
      if (commentId && demoPages.includes(entry.pageId)) {
        await api.userWriteImpacts(issueKey, withStatus(verdict, { commentId }));
      }
    }
    return { ...entry, status: verdict };
  }

  /**
   * For recording a demo more than once: puts a changed decision back to its old
   * wording, and removes what Ripple wrote about the change. Demo pages only.
   */
  async function reset({ changeId, pageId }) {
    if (!demoPages.includes(pageId)) throw new Error('Only a demo page can be reset');
    const issues = await api.userImpactedIssues(pageId);
    const entry = issues.flatMap((i) => i.entries).find((e) => e.changeId === changeId && e.pageId === pageId);
    if (!entry) throw new Error('There is nothing to reset. Reload the page.');
    const { decisionId } = entry;
    const [current, old] = await Promise.all([api.userPage(pageId), api.userPage(pageId, entry.baseVersion)]);
    if (!current || !old) throw new Error('You do not have access to this');
    const doc = withDecisionFrom(current.doc, old.doc, decisionId);
    if (!doc) throw new Error('The decision is no longer on the page. Restore it from the page history.');

    // Saved before the edit, so the page trigger does not report the reset as a change.
    const snapshot = await store.getSnapshot(pageId);
    const version = current.version + 1;
    await store.saveSnapshot(pageId, { version, decisions: extractDecisions(doc) });
    try {
      await api.updateUserPage(pageId, { title: current.title, version, doc, message: 'Ripple: reset the demo decision' });
    } catch (error) {
      if (snapshot) await store.saveSnapshot(pageId, snapshot);
      throw error;
    }

    const keys = new Set([
      ...issues.map((i) => i.key),
      ...((await store.getImpacted(pageId, decisionId)) ?? []),
      ...(await api.taggedIssues(pageId)),
    ]);
    for (const key of keys) {
      const entries = await api.readImpacts(key);
      const same = (e) => e.pageId === pageId && e.decisionId === decisionId;
      const mine = entries.filter(same);
      if (!mine.length) continue;
      for (const { commentId } of mine) {
        if (commentId) await api.userDeleteComment(key, commentId);
      }
      await api.writeImpacts(key, entries.filter((e) => !same(e)));
    }
    await store.saveImpacted(pageId, decisionId, []);
  }

  return { analyzePage, listForViewer, decide, reset };
}
