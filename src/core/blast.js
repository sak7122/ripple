import { howFar, withReported } from './reach.js';

/**
 * How far a changed decision reaches beyond the issue Ripple flagged, read from
 * Teamwork Graph. The caller supplies `query`, so the same code runs in the UI
 * (bridge) and behind the Rovo and MCP action (backend). Both run as the person
 * asking, so results are already filtered to what that person can see.
 */

// The pause before each round of retries. Rate-limited calls are refused within
// about 100ms, so several rounds fit inside the time budget.
const WAITS_MS = [400, 700, 1000, 1500, 2000, 2500, 3000];

// Parsed so that it comes back encoded: Bitbucket puts braces in its links.
const httpsOnly = (url) =>
  typeof url === 'string' && url.startsWith('https://') && URL.canParse(url) ? new URL(url).href : null;

// One curated query per source, so one failing does not lose the others.
// Order matters: when time runs short, the sources at the end are dropped.
const SOURCES = [
  {
    key: 'linked',
    label: 'linked work',
    field: 'jiraWorkItemHierarchy',
    operation: 'ripple_linkedWork',
    select: '... on JiraWorkItem { key summary webUrl status { name } }',
    on: 'issue',
    read: (nodes) => nodes
      .filter((n) => n.key)
      .map((n) => ({ key: n.key, summary: n.summary ?? '', status: n.status?.name ?? '', url: httpsOnly(n.webUrl) })),
  },
  {
    key: 'pulls',
    label: 'pull requests',
    field: 'jiraWorkItemLinkedExternalPullRequests',
    operation: 'ripple_pullRequests',
    select: '... on ExternalPullRequest { title url status }',
    on: 'issue',
    read: (nodes) => nodes
      .filter((n) => n.title)
      .map((n) => ({ title: n.title, status: (n.status ?? 'UNKNOWN').toLowerCase(), url: httpsOnly(n.url) })),
  },
  {
    key: 'deployments',
    label: 'deployments',
    field: 'jiraWorkItemLinkedExternalDeployments',
    operation: 'ripple_deployments',
    select: '... on ExternalDeployment { displayName state url environment { displayName type } }',
    on: 'issue',
    read: (nodes) => nodes
      .filter((n) => n.state)
      .map((n) => ({
        name: n.displayName ?? '',
        state: n.state.toLowerCase(),
        environment: n.environment?.displayName ?? '',
        production: n.environment?.type === 'PRODUCTION',
        url: httpsOnly(n.url),
      })),
  },
  {
    key: 'people',
    label: 'people',
    field: 'confluencePageContributors',
    operation: 'ripple_decisionPeople',
    select: '... on AtlassianUser { accountId name }',
    on: 'page',
    read: (nodes) => {
      const named = new Map(nodes.filter((n) => n.name).map((n) => [n.accountId, { name: n.name }]));
      return [...named.values()];
    },
  },
  {
    key: 'goals',
    label: 'goals',
    field: 'jiraWorkItemGoals',
    operation: 'ripple_linkedGoals',
    select: '... on AtlassianGoal { key name }',
    on: 'issue',
    read: (nodes) => nodes.filter((n) => n.name).map((n) => ({ key: n.key ?? '', name: n.name })),
  },
];

const textOf = (source) => `query ${source.operation}($id: ID!) {
  ${source.field}(id: $id, first: 25) { edges { node { ${source.select} } } }
}`;

const retryable = (errors) =>
  errors.some((e) => e.extensions?.retryable === true || /RATE_LIMIT/.test(e.extensions?.code ?? ''));

function aris({ cloudId, issueId, pageId }) {
  if (!/^[A-Za-z0-9-]+$/.test(cloudId ?? '')) throw new Error('Unknown site');
  if (!/^\d+$/.test(issueId ?? '')) throw new Error('Unknown issue');
  if (pageId !== undefined && !/^\d+$/.test(pageId)) throw new Error('Unknown page');
  return {
    issue: `ari:cloud:jira:${cloudId}:issue/${issueId}`,
    page: pageId && `ari:cloud:confluence:${cloudId}:page/${pageId}`,
  };
}

export function createBlastRadius({
  query,
  now = Date.now,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  budgetMs = 15000,
  // Other ways to read a source, by key, for when the graph will not answer.
  fallback = {},
}) {
  /** One try at one source: its nodes, or whether it is worth trying again. */
  async function attempt(source, id) {
    let response;
    try {
      response = await query(textOf(source), { id });
    } catch (error) {
      return { retry: /RATE_LIMIT/.test(error?.message ?? '') };
    }
    // The graph reports failures with HTTP 200, so errors decide.
    const errors = response?.errors ?? [];
    const connection = response?.data?.[source.field];
    if (!errors.length && connection) return { nodes: (connection.edges ?? []).map((edge) => edge.node ?? {}) };
    return { retry: retryable(errors) };
  }

  return async function blastRadius(ids) {
    const targets = aris(ids);
    const deadline = now() + budgetMs;
    const result = { linked: [], pulls: [], deployments: [], goals: [], people: [], incomplete: [] };
    const wanted = SOURCES.filter((source) => targets[source.on]);
    const read = new Set();
    let pending = wanted;
    // Every source is tried before any is retried, so one that stays rate limited
    // cannot starve the rest. One at a time: the graph rate limits bursts.
    for (let round = 0; pending.length && round <= WAITS_MS.length; round++) {
      if (round > 0) {
        if (now() + WAITS_MS[round - 1] >= deadline) break;
        await sleep(WAITS_MS[round - 1]);
      }
      const again = [];
      for (const source of pending) {
        if (now() >= deadline) break;
        const outcome = await attempt(source, targets[source.on]);
        if (outcome.nodes) {
          result[source.key] = source.read(outcome.nodes);
          read.add(source);
        } else if (outcome.retry) {
          again.push(source);
        }
      }
      pending = again;
    }
    for (const source of wanted) {
      if (read.has(source) || !fallback[source.key]) continue;
      try {
        result[source.key] = await fallback[source.key](ids);
        read.add(source);
      } catch {
        // Stays in `incomplete`.
      }
    }
    result.incomplete = wanted.filter((source) => !read.has(source)).map((source) => source.label);
    result.reach = howFar(result);
    return result;
  };
}

/** The blast radius for one issue, from the newest change that still affects it. */
export async function blastForIssue(radius, { changes, issueKey, cloudId }) {
  for (const change of changes) {
    const impact = change.impacts.find((i) => i.key === issueKey && i.status !== 'dismissed');
    if (impact) {
      const result = await radius({ cloudId, issueId: impact.id, pageId: change.pageId });
      return impact.code ? { ...result, reach: withReported(result.reach, impact.code) } : result;
    }
  }
  return null;
}
