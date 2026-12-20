import api, { route } from '@forge/api';
import { commentDoc } from './core/comment.js';

const FIELDS = ['summary', 'description', 'status', 'labels'];
const MAX_CANDIDATES = 300;
const MAX_LISTED = 100;
// Must match the jira:entityProperty module in manifest.yml.
const PROPERTY = 'ripple';
const PAGE_FIELD = 'ripplePage';
const CODE_PROPERTY = 'ripple-code';
// Marks issues Ripple made itself, which are never flagged as new work.
const OWN_PROPERTY = 'ripple-own';

const JSON_HEADERS = { Accept: 'application/json', 'Content-Type': 'application/json' };

async function json(response, action) {
  if (!response.ok) throw new Error(`${action} failed with status ${response.status}`);
  return response.json();
}

async function search(client, body, max) {
  const issues = [];
  let nextPageToken;
  do {
    const data = await json(
      await client.requestJira(route`/rest/api/3/search/jql`, {
        method: 'POST',
        headers: JSON_HEADERS,
        body: JSON.stringify({ ...body, maxResults: 100, ...(nextPageToken && { nextPageToken }) }),
      }),
      'Jira search',
    );
    issues.push(...(data.issues ?? []));
    nextPageToken = data.nextPageToken;
  } while (nextPageToken && issues.length < max);
  return issues;
}

const pageClause = (pageId) => {
  if (!pageId) return `${PAGE_FIELD} is not EMPTY`;
  if (!/^\d+$/.test(pageId)) throw new Error('Page ID must be numeric');
  return `${PAGE_FIELD} = "${pageId}"`;
};

const pageRoute = (pageId, version) =>
  version
    ? route`/wiki/api/v2/pages/${pageId}?body-format=atlas_doc_format&version=${version}`
    : route`/wiki/api/v2/pages/${pageId}?body-format=atlas_doc_format`;

const toPage = (page, version) => ({
  title: page.title,
  status: page.status,
  version: version ?? page.version.number,
  url: `${page._links?.base ?? ''}${page._links?.webui ?? ''}`,
  doc: JSON.parse(page.body?.atlas_doc_format?.value || '{}'),
});

const toIssue = (issue) => ({
  id: issue.id,
  key: issue.key,
  summary: issue.fields?.summary ?? '',
  issueStatus: issue.fields?.status?.name ?? '',
  done: issue.fields?.status?.statusCategory?.key === 'done',
  description: issue.fields?.description,
  labels: issue.fields?.labels ?? [],
  entries: issue.properties?.[PROPERTY]?.entries ?? [],
  code: issue.properties?.[CODE_PROPERTY],
});

async function writeProperty(client, issueKey, entries) {
  const target = route`/rest/api/3/issue/${issueKey}/properties/${PROPERTY}`;
  const response = entries.length
    ? await client.requestJira(target, {
        method: 'PUT',
        headers: JSON_HEADERS,
        body: JSON.stringify({ pageIds: [...new Set(entries.map((e) => e.pageId))], entries }),
      })
    : await client.requestJira(target, { method: 'DELETE' });
  if (!response.ok) throw new Error(`Saving to ${issueKey} failed with status ${response.status}`);
}

/**
 * Analysis runs as the app. Anything shown to, or written for, a person runs
 * as that person.
 */
export const atlassian = {
  async getPage(pageId, version) {
    const response = await api.asApp().requestConfluence(pageRoute(pageId, version));
    return toPage(await json(response, 'Reading the page'), version);
  },

  async userPage(pageId, version) {
    const response = await api.asUser().requestConfluence(pageRoute(pageId, version));
    if (response.status === 403 || response.status === 404) return null;
    return toPage(await json(response, 'Reading the page'), version);
  },

  searchIssues: (jql) => search(api.asApp(), { jql, fields: FIELDS, properties: [CODE_PROPERTY] }, MAX_CANDIDATES),

  userSearchIssues: (jql) => search(api.asUser(), { jql, fields: FIELDS, properties: [CODE_PROPERTY] }, MAX_LISTED),

  async taggedIssues(pageId) {
    const issues = await search(api.asApp(), { jql: pageClause(pageId), fields: ['summary'] }, MAX_CANDIDATES);
    return issues.map((issue) => issue.key);
  },

  /** Every recorded flag on the site, newest issues first: how Ripple knows which decisions to watch. */
  async flaggedEntries() {
    const jql = `${pageClause()} ORDER BY updated DESC`;
    const issues = await search(api.asApp(), { jql, fields: ['summary'], properties: [PROPERTY] }, MAX_LISTED);
    return issues.flatMap((issue) => issue.properties?.[PROPERTY]?.entries ?? []);
  },

  /** One issue with what matching needs, or null if there is no such issue. */
  async appIssue(issueKey) {
    const fields = [...FIELDS, 'project', 'created'].join(',');
    const properties = [PROPERTY, CODE_PROPERTY, OWN_PROPERTY].join(',');
    const response = await api
      .asApp()
      .requestJira(route`/rest/api/3/issue/${issueKey}?fields=${fields}&properties=${properties}`);
    if (response.status === 404) return null;
    return json(response, `Reading ${issueKey}`);
  },

  async readImpacts(issueKey) {
    const response = await api.asApp().requestJira(route`/rest/api/3/issue/${issueKey}/properties/${PROPERTY}`);
    // No property yet, or the issue has gone.
    if (response.status === 404) return [];
    return (await json(response, `Reading ${issueKey}`)).value?.entries ?? [];
  },

  writeImpacts: (issueKey, entries) => writeProperty(api.asApp(), issueKey, entries),

  /** An issue's code context. `found` is false when there is no such issue. */
  async readCode(issueKey) {
    const response = await api
      .asApp()
      .requestJira(route`/rest/api/3/issue/${issueKey}?fields=summary&properties=${CODE_PROPERTY}`);
    if (response.status === 404) return { found: false };
    const issue = await json(response, `Reading ${issueKey}`);
    return { found: true, code: issue.properties?.[CODE_PROPERTY] };
  },

  async writeCode(issueKey, code) {
    const response = await api.asApp().requestJira(route`/rest/api/3/issue/${issueKey}/properties/${CODE_PROPERTY}`, {
      method: 'PUT',
      headers: JSON_HEADERS,
      body: JSON.stringify(code),
    });
    if (!response.ok) throw new Error(`Saving code context to ${issueKey} failed with status ${response.status}`);
  },

  userWriteImpacts: (issueKey, entries) => writeProperty(api.asUser(), issueKey, entries),

  async userIssue(issueKey) {
    const response = await api
      .asUser()
      .requestJira(route`/rest/api/3/issue/${issueKey}?fields=summary,status,description,labels&properties=${PROPERTY},${CODE_PROPERTY}`);
    if (response.status === 403 || response.status === 404) return null;
    return toIssue(await json(response, `Reading ${issueKey}`));
  },

  /** Issues linked to this one, in the shape the blast radius uses. */
  async userLinkedIssues(issueId) {
    const response = await api.asUser().requestJira(route`/rest/api/3/issue/${issueId}?fields=issuelinks`);
    const issue = await json(response, 'Reading linked issues');
    return (issue.fields?.issuelinks ?? [])
      .map((link) => link.outwardIssue ?? link.inwardIssue)
      .filter(Boolean)
      .map((other) => ({
        key: other.key,
        summary: other.fields?.summary ?? '',
        status: other.fields?.status?.name ?? '',
        url: null,
      }));
  },

  /** Whether the issue matches a JQL clause, as the person asking. */
  async userIssueMatches(issueId, clause) {
    if (!/^\d+$/.test(String(issueId))) throw new Error('issue ID must be numeric');
    const found = await search(api.asUser(), { jql: `id = ${issueId} AND ${clause}`, fields: ['summary'] }, 1);
    return found.length > 0;
  },

  async userImpactedIssues(pageId) {
    const body = {
      jql: `${pageClause(pageId)} ORDER BY updated DESC`,
      fields: FIELDS,
      properties: [PROPERTY, CODE_PROPERTY],
    };
    return (await search(api.asUser(), body, MAX_LISTED)).map(toIssue);
  },

  // The sample data button. Everything here runs as the person who pressed it.

  async userSpaces() {
    const response = await api.asUser().requestConfluence(route`/wiki/api/v2/spaces?status=current&sort=name&limit=50`);
    const data = await json(response, 'Listing spaces');
    return (data.results ?? []).map((s) => ({ id: String(s.id), key: s.key, name: s.name }));
  },

  async userProjects() {
    const response = await api
      .asUser()
      .requestJira(route`/rest/api/3/project/search?action=create&orderBy=name&maxResults=50`);
    const data = await json(response, 'Listing projects');
    return (data.values ?? []).map((p) => ({ key: p.key, name: p.name }));
  },

  async createUserPage(spaceId, title, doc) {
    const response = await api.asUser().requestConfluence(route`/wiki/api/v2/pages`, {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify({
        spaceId,
        status: 'current',
        title,
        body: { representation: 'atlas_doc_format', value: JSON.stringify(doc) },
      }),
    });
    const page = await json(response, 'Creating the sample page');
    return { id: String(page.id), url: `${page._links?.base ?? ''}${page._links?.webui ?? ''}` };
  },

  async updateUserPage(pageId, { title, version, doc, message }) {
    const response = await api.asUser().requestConfluence(route`/wiki/api/v2/pages/${pageId}`, {
      method: 'PUT',
      headers: JSON_HEADERS,
      body: JSON.stringify({
        id: pageId,
        status: 'current',
        title,
        body: { representation: 'atlas_doc_format', value: JSON.stringify(doc) },
        version: { number: version, message },
      }),
    });
    await json(response, 'Editing the page');
  },

  async userIssueType(projectKey) {
    const response = await api.asUser().requestJira(route`/rest/api/3/issue/createmeta/${projectKey}/issuetypes`);
    const data = await json(response, `Reading issue types in ${projectKey}`);
    const types = (data.issueTypes ?? data.values ?? []).filter((t) => !t.subtask);
    const type = types.find((t) => t.name === 'Task') ?? types[0];
    if (!type) throw new Error(`${projectKey} has no issue type Ripple can use`);
    return type.id;
  },

  async createUserIssue(projectKey, issueTypeId, summary, description, kind = 'sample') {
    const response = await api.asUser().requestJira(route`/rest/api/3/issue`, {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify({
        fields: { project: { key: projectKey }, issuetype: { id: issueTypeId }, summary, description },
        properties: [{ key: OWN_PROPERTY, value: { kind } }],
      }),
    });
    return (await json(response, `Creating an issue in ${projectKey}`)).key;
  },

  async userBlockIssue(blocker, blocked) {
    const response = await api.asUser().requestJira(route`/rest/api/3/issueLink`, {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify({ type: { name: 'Blocks' }, inwardIssue: { key: blocker }, outwardIssue: { key: blocked } }),
    });
    if (!response.ok) throw new Error(`Linking ${blocker} to ${blocked} failed with status ${response.status}`);
  },

  async userRelateIssues(from, to) {
    const response = await api.asUser().requestJira(route`/rest/api/3/issueLink`, {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify({ type: { name: 'Relates' }, inwardIssue: { key: from }, outwardIssue: { key: to } }),
    });
    if (!response.ok) throw new Error(`Linking ${from} to ${to} failed with status ${response.status}`);
  },

  async addComment(issueKey, change) {
    const body = commentDoc(change, { includeWording: change.includeWording });
    const response = await api.asUser().requestJira(route`/rest/api/3/issue/${issueKey}/comment`, {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify({ body }),
    });
    return (await json(response, 'Adding the comment')).id;
  },

  async userDeleteComment(issueKey, commentId) {
    const response = await api.asUser().requestJira(route`/rest/api/3/issue/${issueKey}/comment/${commentId}`, {
      method: 'DELETE',
    });
    // Already deleted by hand is fine.
    if (!response.ok && response.status !== 404) throw new Error(`Removing a comment from ${issueKey} failed with status ${response.status}`);
  },
};
