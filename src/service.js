import { createHash } from 'node:crypto';
import { diffDecisions, extractDecisions, onlyAdds, withDecisionFrom } from './core/decisions.js';
import { codeLink } from './core/code.js';
import { apiUrl, snippetsFor } from './core/snippet.js';
import { cleanAnswer, explainPrompt, textOf } from './core/explain.js';
import { followUpFor } from './core/comment.js';
import { candidateQueries, evidenceFor, rankImpacts, scoreIssue } from './core/matcher.js';
import { decide as decideAction } from './core/verdict.js';
import { SAMPLE_COMMIT, SAMPLE_FILES, SAMPLE_SOURCE } from './sample-code.js';

const MAX_ENTRIES_PER_ISSUE = 10;
const MAX_AGENT_CHANGES = 3;
const MAX_AGENT_FILES = 3;
const MAX_AGENT_LINES = 30;
const MAX_AGENT_LINE = 240;
const MAX_WATCHED_DECISIONS = 25;
const MAX_PREVIEW_TEXT = 2000;
// Sample pages made before Ripple recorded which project a sample belongs to.
const SAMPLE_TITLE = /\(Ripple sample /;
const ISSUE_KEY = /^[A-Z][A-Z0-9_]*-\d+$/;

// What a person can do to a flag, by the state it is in. Anything else changes nothing.
const NEXT = {
  confirmed: { open: 'confirmed' },
  dismissed: { open: 'dismissed' },
  resolved: { confirmed: 'resolved' },
  // A confirmation is not undone: its comment is already posted.
  undo: { dismissed: 'open', resolved: 'confirmed' },
};

// A decision page can be restricted and an issue property cannot, so words that matched
// are worked out again for each viewer. Flags saved by older versions still carry them.
const unworded = ({ evidence, ...entry }) => entry;

function explain(details, issue, pageId) {
  const [diff] = diffDecisions([{ id: 'd', text: details.before }], details.after ? [{ id: 'd', text: details.after }] : []);
  const lines = diff ? evidenceFor(diff, issue, pageId) : [];
  return lines.length ? lines : ['This ticket has been edited since Ripple flagged it.'];
}

const fingerprint = (text) => createHash('sha256').update(text).digest('hex').slice(0, 16);

/**
 * Application logic. Atlassian APIs and storage are injected so that this file
 * can be tested without Forge.
 *
 * Forge storage may be separate for Jira and Confluence, so impacts live on the Jira
 * issues themselves, where both can read them. Only references are stored there:
 * decision text is read from Confluence as the person looking at it.
 */
export function createService({ api, store, demoPages = [], now = () => new Date().toISOString(), log = console.warn, load, llm }) {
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
    const textAt = decisionReader(pageId);
    const recorded = [];

    for (const diff of diffDecisions(before, after)) {
      const change = {
        changeId: `${pageId}-${diff.id}-${page.version}`,
        pageId,
        decisionId: diff.id,
        baseVersion,
        version: page.version,
        mark: fingerprint(diff.after),
        detectedAt: now(),
        ...(sample && { sampleProject: sample.projectKey }),
      };
      const impacts = await record(change, diff, sample, textAt);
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
  async function candidates(diff, sample, flagged = []) {
    const jql = candidateQueries(diff);
    if (!jql) return [];
    if (!sample) return search(jql);
    if (!sample.issueKeys.length) return [];
    const within = (query) => api.searchIssues(`project = "${sample.projectKey}" AND ${query}`);
    const issues = [...(jql.named ? await within(jql.named) : []), ...(await within(jql.open))]
      .filter((issue, i, all) => all.findIndex((other) => other.key === issue.key) === i);
    // Tickets made later and flagged as new work belong to the sample too.
    return issues.filter((issue) => sample.issueKeys.includes(issue.key) || flagged.includes(issue.key));
  }

  async function search(jql, find = api.searchIssues) {
    const found = new Map();
    const add = (issues, extra) => {
      for (const issue of issues) found.set(issue.key, { ...found.get(issue.key), ...issue, ...extra });
    };
    if (jql.named) add(await find(jql.named));
    add(await find(jql.open));
    // Both need something a site may not have: code reports, or development data.
    const extras = [[jql.code, {}], [jql.shipped, { shipped: true }]];
    for (const [query, extra] of extras) {
      if (!query) continue;
      try {
        add(await find(query), extra);
      } catch (error) {
        log(`Skipped a candidate search: ${error.message}`);
      }
    }
    return [...found.values()];
  }

  /** How one decision was worded in any version of the page, or null if that cannot be read. */
  function decisionReader(pageId) {
    const cache = new Map();
    return async (version, decisionId) => {
      if (!cache.has(version)) cache.set(version, api.getPage(pageId, version).catch(() => null));
      const page = await cache.get(version);
      return (page && extractDecisions(page.doc).find((d) => d.id === decisionId)?.text) || null;
    };
  }

  /**
   * Writes a change to the affected issues and clears what it replaces. Work flagged by
   * an earlier edit is compared with the wording from before that edit as well: it does
   * not stop following REST because someone later reworded "use gRPC".
   */
  async function record(change, diff, sample, textAt) {
    const { pageId, decisionId } = change;
    const same = (e) => e.pageId === pageId && e.decisionId === decisionId;
    const previous = [...((await store.getImpacted(pageId, decisionId)) ?? []), ...(await api.taggedIssues(pageId))];
    const existing = new Map();
    for (const key of new Set(previous)) existing.set(key, await api.readImpacts(key));

    const impactsOf = async (d) => new Map(rankImpacts(d, await candidates(d, sample, previous), pageId).map((i) => [i.key, i]));
    const latest = await impactsOf(diff);
    const earlier = new Map();
    for (const entries of existing.values()) {
      const base = entries.find(same)?.baseVersion;
      if (base === undefined || base === change.baseVersion || earlier.has(base)) continue;
      const text = await textAt(base, decisionId);
      const [since] = text ? diffDecisions([{ id: decisionId, text }], diff.after ? [{ id: decisionId, text: diff.after }] : []) : [];
      earlier.set(base, since ? await impactsOf(since) : new Map());
    }

    const found = new Map();
    for (const [baseVersion, impacts] of [[change.baseVersion, latest], ...earlier]) {
      for (const [key, impact] of impacts) if (!found.has(key)) found.set(key, { impact, baseVersion });
    }
    // An issue stays with the wording it was first flagged against, while that still fits.
    for (const [key, entries] of existing) {
      const base = entries.find(same)?.baseVersion;
      const impact = earlier.get(base)?.get(key);
      if (impact) found.set(key, { impact, baseVersion: base });
    }

    const keys = [...new Set([...found.keys(), ...previous])];
    // Remembered first, so a half-finished run can still be cleaned up.
    await store.saveImpacted(pageId, decisionId, keys);

    const kept = [];
    for (const key of keys) {
      const entries = existing.get(key) ?? (await api.readImpacts(key));
      const old = entries.find(same);
      const match = found.get(key);
      // Already recorded for this wording: keep any verdict a person has given.
      if (old?.mark === change.mark) {
        if (!match) kept.push(key);
        continue;
      }
      if (!old && !match) continue;
      const rest = entries.filter((e) => !same(e));
      if (!match && (await verdictToKeep(old, old.baseVersion, diff, textAt)) !== 'open') {
        // Fixing or closing a ticket stops it matching. That is no reason to forget it was dealt with.
        rest.unshift({ ...unworded(old), ...change, baseVersion: old.baseVersion });
        kept.push(key);
      }
      if (match) {
        const { level, score } = match.impact;
        const status = await verdictToKeep(old, match.baseVersion, diff, textAt);
        rest.unshift({
          ...change,
          baseVersion: match.baseVersion,
          level,
          score,
          status,
          ...(status !== 'open' && old?.finished && { finished: true }),
          ...(old?.commentId && { commentId: old.commentId }),
          ...(old?.followUp && old.baseVersion === match.baseVersion && { followUp: old.followUp }),
        });
      }
      await api.writeImpacts(key, rest.slice(0, MAX_ENTRIES_PER_ISSUE).map(unworded));
    }
    await store.saveImpacted(pageId, decisionId, [...found.keys(), ...kept]);
    return [...found.values()].map(({ impact }) => impact).sort((a, b) => b.score - a.score || a.key.localeCompare(b.key));
  }

  /**
   * Compares one new or edited issue with the decisions that have already changed,
   * so work that turns up later is flagged too. Returns the key if it was flagged.
   */
  async function checkIssue(issueKey) {
    if (!ISSUE_KEY.test(issueKey ?? '')) return [];
    const issue = await api.appIssue(issueKey);
    if (!issue || issue.properties?.['ripple-own']) return [];
    const judged = new Set((issue.properties?.ripple?.entries ?? []).map((e) => `${e.pageId}:${e.decisionId}`));

    const decisions = new Map();
    for (const entry of await api.flaggedEntries()) {
      const id = `${entry.pageId}:${entry.decisionId}`;
      if (judged.has(id)) continue;
      if (!decisions.has(id)) decisions.set(id, { latest: entry, bases: new Set() });
      const known = decisions.get(id);
      if (entry.version > known.latest.version) known.latest = entry;
      known.bases.add(entry.baseVersion);
    }

    const flags = [];
    for (const { latest, bases } of [...decisions.values()].slice(0, MAX_WATCHED_DECISIONS)) {
      const { changeId, pageId, decisionId, version, mark, detectedAt, sampleProject } = latest;
      if (sampleProject) {
        const created = Date.parse(issue.fields?.created);
        if (issue.fields?.project?.key !== sampleProject || !(created > Date.parse(detectedAt))) continue;
      }
      const page = await api.getPage(pageId).catch(() => null);
      if (!page || page.status === 'trashed' || (!sampleProject && SAMPLE_TITLE.test(page.title))) continue;
      const after = extractDecisions(page.doc).find((d) => d.id === decisionId)?.text ?? '';
      if (fingerprint(after) !== mark) continue;

      const textAt = decisionReader(pageId);
      for (const baseVersion of [...bases].sort((a, b) => b - a)) {
        const before = await textAt(baseVersion, decisionId);
        if (!before) continue;
        const [diff] = diffDecisions([{ id: decisionId, text: before }], after ? [{ id: decisionId, text: after }] : []);
        const impact = diff && scoreIssue(diff, issue, pageId);
        if (!impact) continue;
        const { level, score } = impact;
        flags.push({
          changeId, pageId, decisionId, baseVersion, version, mark, detectedAt,
          ...(sampleProject && { sampleProject }),
          level, score, status: 'open', late: true,
        });
        break;
      }
    }
    if (!flags.length) return [];

    // Read again: a page check or a person may have written while this was running.
    const current = await api.readImpacts(issueKey);
    const fresh = flags.filter((f) => !current.some((e) => e.pageId === f.pageId && e.decisionId === f.decisionId));
    if (!fresh.length) return [];
    await api.writeImpacts(issueKey, [...fresh, ...current].slice(0, MAX_ENTRIES_PER_ISSUE).map(unworded));
    return [issueKey];
  }

  /** A person's verdict stands while the decision only gains detail. Anything more asks again. */
  async function verdictToKeep(old, baseVersion, diff, textAt) {
    if (!old || old.status === 'open' || old.baseVersion !== baseVersion || !diff.after) return 'open';
    const judged = await textAt(old.version, old.decisionId);
    return judged && onlyAdds(judged, diff.after) ? old.status : 'open';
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
        const { level, score } = entry;
        // Closing a ticket after it was confirmed deals with it. One that was already closed then is another matter.
        const closed = entry.status === 'confirmed' && !entry.finished && issue.done === true;
        changes.get(id).impacts.push({
          key: issue.key, id: issue.id, summary: issue.summary, issueStatus: issue.issueStatus, level, score,
          source: {
            key: issue.key,
            fields: { summary: issue.summary, description: issue.description, labels: issue.labels },
            properties: { 'ripple-code': issue.code },
          },
          status: closed ? 'resolved' : entry.status,
          ...(closed && { closed }),
          ...(entry.late && { late: true }),
          ...(entry.followUp && { followUp: entry.followUp }),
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
        const decided = impacts.map(({ context, source, ...impact }) => ({
          ...impact,
          evidence: explain(details, source, id),
          ...judge(details, context),
        }));
        return { id: changeId, pageId: id, version, detectedAt, resettable: demoPages.includes(id), ...details, impacts: decided };
      }),
    );
    return listed.filter(Boolean).sort((a, b) => b.detectedAt.localeCompare(a.detectedAt));
  }

  /** What the banner on a decision page says to this viewer, or null for no banner. */
  async function bannerFor(pageId) {
    if (!/^\d+$/.test(pageId ?? '')) return null;
    const tickets = new Map();
    for (const change of await listForViewer({ pageId })) {
      for (const { key, summary, status, decision } of change.impacts) {
        if (status !== 'dismissed' && status !== 'resolved' && !tickets.has(key)) tickets.set(key, { key, summary, action: decision.action });
      }
    }
    if (!tickets.size) return null;
    const count = tickets.size === 1 ? '1 ticket' : `${tickets.size} tickets`;
    return { title: `${count} may still follow an older version of a decision on this page`, tickets: [...tickets.values()] };
  }

  function judge(change, context) {
    const link = codeLink(change, context);
    if (!link) return { code: null, decision: decideAction(null) };
    const { stage, environment } = context;
    return { code: { ...link, stage, environment }, decision: decideAction(link, stage) };
  }

  /** Records a person's verdict, as that person. Confirming also comments. */
  async function decide({ changeId, issueKey, verdict, includeWording }) {
    if (!Object.hasOwn(NEXT, verdict ?? '')) throw new Error('Unknown verdict');
    if (!ISSUE_KEY.test(issueKey ?? '')) throw new Error('Unknown issue');
    const issue = await api.userIssue(issueKey);
    if (!issue) throw new Error('You do not have access to this');
    const entry = issue.entries.find((e) => e.changeId === changeId);
    if (!entry) throw new Error('This decision has changed again. Reload to see the latest.');
    const details = await pageReader()(entry);
    if (!details) throw new Error('You do not have access to this');
    const status = NEXT[verdict][entry.status];
    if (!status) return entry;

    const finished = verdict === 'confirmed' && issue.done ? { finished: true } : {};
    const withStatus = (status, extra) => issue.entries.map((e) => unworded(e === entry ? { ...e, ...extra, status } : e));
    // Saved before commenting, so a refused save can never lead to repeat comments.
    await api.userWriteImpacts(issueKey, withStatus(status, finished));
    if (verdict === 'confirmed') {
      let commentId;
      try {
        commentId = await api.addComment(issueKey, {
          ...details,
          pageId: entry.pageId,
          includeWording: includeWording === true,
          decision: judge(details, issue.code).decision,
        });
      } catch (error) {
        await api.userWriteImpacts(issueKey, withStatus('open'));
        throw error;
      }
      // Remembered so a demo reset can take the comment away again.
      if (commentId && demoPages.includes(entry.pageId)) {
        await api.userWriteImpacts(issueKey, withStatus(status, { ...finished, commentId }));
      }
    }
    return { ...entry, status };
  }

  /** Makes the ticket for the work a change calls for, as the person asking. Once per flag. */
  async function followUp({ changeId, issueKey }) {
    if (!ISSUE_KEY.test(issueKey ?? '')) throw new Error('Unknown issue');
    const issue = await api.userIssue(issueKey);
    if (!issue) throw new Error('You do not have access to this');
    const entry = issue.entries.find((e) => e.changeId === changeId);
    if (!entry) throw new Error('This decision has changed again. Reload to see the latest.');
    const details = await pageReader()(entry);
    if (!details) throw new Error('You do not have access to this');
    if (entry.followUp) return { key: entry.followUp };
    if (entry.status === 'dismissed') throw new Error('This ticket was marked not affected. Undo that first.');

    const project = issueKey.slice(0, issueKey.lastIndexOf('-'));
    const { summary, doc } = followUpFor(issueKey, { ...details, pageId: entry.pageId, decision: judge(details, issue.code).decision });
    const key = await api.createUserIssue(project, await api.userIssueType(project), summary, doc, 'followup');
    await api.userWriteImpacts(issueKey, issue.entries.map((e) => unworded(e === entry ? { ...e, followUp: key } : e)));
    try {
      await api.userRelateIssues(key, issueKey);
    } catch (error) {
      // A site can rename or remove the link type. The description still names the issue.
      log(`Could not link ${key} to ${issueKey}: ${error.message}`);
    }
    return { key };
  }

  /**
   * The lines of code behind a flag. Read from the public repository and commit the
   * pipeline reported, and never from anything the browser sends beyond the ticket and change.
   * Nothing is stored. The public sample repository falls back to a bundled copy.
   */
  async function readCode({ changeId, issueKey }) {
    if (!ISSUE_KEY.test(issueKey ?? '')) throw new Error('Unknown issue');
    const issue = await api.userIssue(issueKey);
    if (!issue) throw new Error('You do not have access to this');
    const entry = issue.entries.find((e) => e.changeId === changeId);
    if (!entry) throw new Error('This decision has changed again. Reload to see the latest.');
    const details = await pageReader()(entry);
    if (!details) throw new Error('You do not have access to this');

    const link = judge(details, issue.code).code;
    if (!link?.source || !link.spots?.length || !load) return { snippets: [], details, link };
    // The public sample repository's files ship with Ripple, for when GitHub cannot be reached.
    const isSample = link.source.host === SAMPLE_SOURCE.host && link.source.repo === SAMPLE_SOURCE.repo;
    const fromBundle = new Set();
    const read = async (url) => {
      try {
        return await load(url);
      } catch (error) {
        log(`Could not read ${url}: ${error.message}`);
        const path = Object.keys(SAMPLE_FILES).find((file) => url === apiUrl(SAMPLE_SOURCE, file, SAMPLE_COMMIT));
        if (!isSample || !path) throw error;
        fromBundle.add(url);
        return SAMPLE_FILES[path];
      }
    };
    const snippets = await snippetsFor({ source: link.source, spots: link.spots, focus: link.focus, load: read });
    return { snippets: snippets.map((s) => (fromBundle.has(apiUrl(link.source, s.path, s.commit)) ? { ...s, bundled: true } : s)), details, link };
  }

  /**
   * The lines behind a ticket's flag, in a shape a Rovo agent can reason over: the decision, the
   * chain, and a few numbered lines per file. As the viewer, so a ticket they cannot see gives
   * nothing. The lines are the code host's text, so they are data for the agent, never instructions.
   */
  async function codeForIssue({ issueKey }) {
    if (!ISSUE_KEY.test(issueKey ?? '')) throw new Error('Unknown issue');
    const changes = [];
    for (const change of (await listForViewer({ issueKey })).slice(0, MAX_AGENT_CHANGES)) {
      const impact = change.impacts.find((i) => i.key === issueKey);
      if (!impact?.code) continue;
      let snippets = [];
      try {
        snippets = (await codeFor({ changeId: change.id, issueKey })).snippets;
      } catch (error) {
        log(`Could not read the code for ${issueKey}: ${error.message}`);
      }
      const files = snippets
        .filter((file) => !file.unavailable && file.lines?.length)
        .slice(0, MAX_AGENT_FILES)
        .map((file) => ({
          path: file.path,
          url: file.url,
          lines: file.lines.slice(0, MAX_AGENT_LINES).map((l) => `${l.n} | ${String(l.text).slice(0, MAX_AGENT_LINE)}`),
        }));
      changes.push({ before: change.before, after: change.after || '(removed)', chain: impact.code.path.join(' -> '), tech: impact.code.tech, files });
    }
    const note = changes.some((c) => c.files.length) ? undefined : 'There are no code lines to show for this ticket.';
    return { issueKey, changes, ...(note && { note }) };
  }

  async function codeFor(request) {
    const { snippets } = await readCode(request);
    return { snippets };
  }

  /**
   * A plain-English sentence or two on where the lines depend on what the decision drops, from a
   * language model. It only explains: what is flagged is decided by rules. Asked as the viewer,
   * kept nowhere, and never an error for the page: no model, no lines or a failed call all come
   * back as `unavailable`.
   */
  async function explainCode(request) {
    const { snippets, details, link } = await readCode(request);
    const prompt = llm && explainPrompt({ before: details?.before, after: details?.after, code: link, snippets });
    if (!prompt) return { unavailable: true };
    try {
      const answer = cleanAnswer(textOf(await llm(prompt)));
      return answer ? { answer } : { unavailable: true };
    } catch (error) {
      log(`Could not explain ${request.issueKey}: ${error.message}`);
      return { unavailable: true };
    }
  }

  /**
   * The tickets that changing a decision would reach, before anyone changes it.
   * Searches as the person asking and writes nothing.
   */
  async function preview({ before, after }) {
    const [was, willBe] = [before, after].map((text) => String(text ?? '').trim());
    if (!was) throw new Error('Write the decision as it is today.');
    if (was.length > MAX_PREVIEW_TEXT || willBe.length > MAX_PREVIEW_TEXT) throw new Error('That is too long for one decision.');
    const [diff] = diffDecisions([{ id: 'preview', text: was }], willBe ? [{ id: 'preview', text: willBe }] : []);
    if (!diff) return { changed: false, impacts: [] };

    const jql = candidateQueries(diff);
    const issues = jql ? await search(jql, (query) => api.userSearchIssues(query)) : [];
    const byKey = new Map(issues.map((issue) => [issue.key, issue]));
    const impacts = rankImpacts(diff, issues, null, 15).map(({ key, summary, level, evidence }) => ({
      key, summary, level, evidence, ...judge(diff, byKey.get(key).properties?.['ripple-code']),
    }));
    return { changed: true, impacts };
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

  return { analyzePage, checkIssue, listForViewer, bannerFor, decide, followUp, codeFor, codeForIssue, explainCode, preview, reset };
}
