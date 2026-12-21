import forge from '@forge/api';
import { chat } from '@forge/llm';
import Resolver from '@forge/resolver';
import { atlassian } from './atlassian.js';
import { blastForIssue, createBlastRadius } from './core/blast.js';
import { worthChecking } from './core/events.js';
import { createIngest } from './core/ingest.js';
import { pullsFromJira } from './core/reach.js';
import { createSample } from './sample.js';
import { createService } from './service.js';
import { store } from './store.js';

// Pages that show a "Reset demo" button. Unset, as in production, means none.
const demoPages = (process.env.RIPPLE_DEMO_PAGES ?? '').split(',').map((id) => id.trim()).filter(Boolean);

// Public source code, read with a plain request and no credentials. Only Bitbucket's API or
// GitHub's raw file host, only a text file, and never more than a few seconds or a few hundred kilobytes.
const SOURCE_HOSTS = ['https://api.bitbucket.org/2.0/repositories/', 'https://raw.githubusercontent.com/'];
const MAX_BYTES = 300_000;
const WAIT_MS = 4000;
async function loadSource(url) {
  if (!SOURCE_HOSTS.some((host) => String(url).startsWith(host))) throw new Error('Not a supported code host');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), WAIT_MS);
  try {
    const response = await forge.fetch(url, { headers: { accept: 'text/plain' }, signal: controller.signal, redirect: 'error' });
    if (!response.ok) throw new Error(`The code host answered ${response.status}`);
    if (Number(response.headers.get('content-length')) > MAX_BYTES) throw new Error('File is too large');
    return (await response.text()).slice(0, MAX_BYTES);
  } finally {
    clearTimeout(timer);
  }
}

// Atlassian-hosted Claude through Forge LLMs, to explain lines of code in plain English. It only
// explains: which tickets are flagged is decided by rules. Cheapest tier, a short answer, no sampling options.
const EXPLAIN_MODEL = 'claude-haiku-5-5';
const llm = ({ system, user }) =>
  chat({
    model: EXPLAIN_MODEL,
    messages: [
      { role: 'system', content: system },
      { role: 'user', content: user },
    ],
    // The model thinks before it writes and the thinking counts, so this is far more than the answer needs.
    max_completion_tokens: 1500,
  });

const service = createService({ api: atlassian, store, demoPages, load: loadSource, llm });
const sample = createSample({ api: atlassian, store, service });
const resolver = new Resolver();

// The issue key comes from Forge's context, never from the browser's payload.
const contextIssue = (req) => req.context.extension?.issue?.key;

resolver.define('listChanges', (req) => service.listForViewer({ issueKey: contextIssue(req) }));
resolver.define('decide', (req) => service.decide(req.payload));
resolver.define('followUp', (req) => service.followUp(req.payload));
// Only the ticket and the change come from the browser. Where the code is comes from what was stored.
resolver.define('codeFor', (req) => service.codeFor({ changeId: req.payload?.changeId, issueKey: req.payload?.issueKey }));
resolver.define('explainCode', (req) => service.explainCode({ changeId: req.payload?.changeId, issueKey: req.payload?.issueKey }));
// The page ID comes from Forge's context, like the issue key.
resolver.define('pageBanner', (req) => service.bannerFor(req.context.extension?.content?.id));
resolver.define('resetDemo', (req) => {
  if (req.context.moduleKey !== 'ripple-overview') throw new Error('A demo can only be reset from the Ripple page');
  return service.reset(req.payload);
});

// The sample data button lives only on the Confluence Ripple page.
const onOverview = (req) => {
  if (req.context.moduleKey !== 'ripple-overview') throw new Error('Sample data is only available on the Ripple page');
};
resolver.define('sampleTargets', (req) => {
  onOverview(req);
  return sample.targets();
});
resolver.define('loadSample', (req) => {
  onOverview(req);
  return sample.load(req.payload);
});
resolver.define('changeSample', (req) => {
  onOverview(req);
  return sample.change(req.payload);
});

resolver.define('preview', (req) => {
  if (req.context.moduleKey !== 'ripple-overview') throw new Error('A decision can only be tried out from the Ripple page');
  return service.preview(req.payload);
});

export const handler = resolver.getDefinitions();

export const onCodeReport = (request) =>
  createIngest({ token: process.env.RIPPLE_INGEST_TOKEN, api: atlassian, check: (key) => service.checkIssue(key) })(request);

export async function onIssueChanged(event) {
  if (!event.issue?.key || !worthChecking(event)) return;
  const flagged = await service.checkIssue(event.issue.key);
  if (flagged.length) console.log(`${event.issue.key}: flagged against a decision that had already changed`);
}

export async function onPageUpdated(event) {
  if (event.content?.type !== 'page') return;
  const changes = await service.analyzePage(String(event.content.id));
  console.log(`Page ${event.content.id}: ${changes.length} decision change(s) recorded`);
}

// Spelled out, because the agent has misread the year in a bare timestamp.
const spokenDate = (iso) =>
  new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });

// Rovo and MCP callers get the same permission-filtered view as the UI.
const summarize = (changes) =>
  changes.slice(0, 10).map((c) => ({
    page: c.pageTitle,
    pageUrl: c.pageUrl,
    kind: c.kind,
    before: c.before,
    after: c.after,
    detectedOn: spokenDate(c.detectedAt),
    affectedIssues: c.impacts
      .filter((i) => i.status !== 'dismissed')
      .slice(0, 15)
      .map(({ key, summary, level, status, evidence, code, decision }) => ({
        key,
        summary,
        level,
        review: status,
        evidence,
        whatToDo: `${decision.action}. ${decision.why}`,
        ...(code && { code: { path: code.path.join(' → '), files: code.files, stage: code.environment || code.stage } }),
      })),
  }));

/** Teamwork Graph as the person asking. Rovo stops waiting at about 20 seconds. */
function graphFor(cloudId) {
  return createBlastRadius({
    budgetMs: 14000,
    // The Preview graph API often rate limits backend calls. Jira can answer these two.
    fallback: {
      linked: ({ issueId }) => atlassian.userLinkedIssues(issueId),
      pulls: ({ issueId }) => pullsFromJira((clause) => atlassian.userIssueMatches(issueId, clause)),
    },
    query: async (text, variables) => {
      const operation = /query (\w+)/.exec(text)[1];
      const response = await forge.asUser().requestTeamworkGraph(text, variables, operation, undefined, {
        'X-Query-Context': `ari:cloud:platform::site/${cloudId}`,
      });
      const body = await response.json();
      // Codes only: the graph's answers contain customer data.
      const codes = (body.errors ?? []).map((e) => e.extensions?.code ?? e.extensions?.classification ?? 'unknown');
      console.log(`Teamwork Graph ${operation}: HTTP ${response.status}${codes.length ? ` ${codes.join(', ')}` : ' ok'}`);
      return body;
    },
  });
}

export async function listImpactsAction(payload, context) {
  const issueKey = payload.issueKey?.trim().toUpperCase() || undefined;
  const pageId = payload.pageId?.trim() || undefined;
  const changes = await service.listForViewer({ issueKey, pageId });
  const result = { changes: summarize(changes) };
  if (!issueKey) return result;

  const cloudId = payload.context?.cloudId ?? context?.installContext?.split('/').pop();
  try {
    const blastRadius = await blastForIssue(graphFor(cloudId), { changes, issueKey, cloudId });
    if (blastRadius) result.blastRadius = blastRadius;
  } catch (error) {
    // The impacts are still worth returning without it.
    console.warn(`Blast radius for ${issueKey} unavailable: ${error.message}`);
  }
  return result;
}

export async function readCodeAction(payload) {
  const issueKey = String(payload.issueKey ?? '').trim().toUpperCase();
  if (!/^[A-Z][A-Z0-9_]+-\d+$/.test(issueKey)) return { error: 'issueKey must be a Jira issue key such as PAY-12' };
  return service.codeForIssue({ issueKey });
}

export async function analyzePageAction(payload) {
  const pageId = String(payload.pageId ?? '').trim();
  if (!/^\d+$/.test(pageId)) return { error: 'pageId must be the numeric Confluence page ID' };
  if (!(await atlassian.userPage(pageId))) return { error: 'Page not found' };
  await service.analyzePage(pageId);
  return { changes: summarize(await service.listForViewer({ pageId })) };
}
