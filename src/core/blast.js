/**
 * How far a changed decision reaches beyond the issue Ripple flagged, read from
 * Teamwork Graph. The caller supplies `query`, so the same code runs in the UI
 * (bridge) and behind the Rovo and MCP action (backend). Both run as the person
 * asking, so results are already filtered to what that person can see.
 */

const ATTEMPTS = 4;
const FIRST_WAIT_MS = 600;

const httpsOnly = (url) => (typeof url === 'string' && url.startsWith('https://') ? url : null);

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
    key: 'goals',
    label: 'goals',
    field: 'jiraWorkItemGoals',
    operation: 'ripple_linkedGoals',
    select: '... on AtlassianGoal { key name }',
    on: 'issue',
    read: (nodes) => nodes.filter((n) => n.name).map((n) => ({ key: n.key ?? '', name: n.name })),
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
}) {
  /** The nodes one source returned, or null if it could not be read. */
  async function fetchNodes(source, id, deadline) {
    for (let attempt = 0; attempt < ATTEMPTS && now() < deadline; attempt++) {
      if (attempt > 0) await sleep(FIRST_WAIT_MS * 2 ** (attempt - 1));
      let response;
      try {
        response = await query(textOf(source), { id });
      } catch (error) {
        if (/RATE_LIMIT/.test(error?.message ?? '')) continue;
        return null;
      }
      // The graph reports failures with HTTP 200, so errors decide.
      const errors = response?.errors ?? [];
      const connection = response?.data?.[source.field];
      if (!errors.length && connection) return (connection.edges ?? []).map((edge) => edge.node ?? {});
      if (!retryable(errors)) return null;
    }
    return null;
  }

  return async function blastRadius(ids) {
    const targets = aris(ids);
    const deadline = now() + budgetMs;
    const result = { linked: [], pulls: [], goals: [], people: [], incomplete: [] };
    // One at a time: the graph rate limits bursts of permission checks.
    for (const source of SOURCES) {
      const id = targets[source.on];
      if (!id) continue;
      const nodes = await fetchNodes(source, id, deadline);
      if (nodes) result[source.key] = source.read(nodes);
      else result.incomplete.push(source.label);
    }
    return result;
  };
}

/** The blast radius for one issue, from the newest change that still affects it. */
export async function blastForIssue(radius, { changes, issueKey, cloudId }) {
  for (const change of changes) {
    const impact = change.impacts.find((i) => i.key === issueKey && i.status !== 'dismissed');
    if (impact) return radius({ cloudId, issueId: impact.id, pageId: change.pageId });
  }
  return null;
}
