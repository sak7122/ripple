import test from 'node:test';
import assert from 'node:assert/strict';
import { blastForIssue, createBlastRadius } from '../src/core/blast.js';

const connection = (field, ...nodes) => ({ data: { [field]: { edges: nodes.map((node) => ({ node })) } } });
const rateLimited = {
  data: { jiraWorkItemHierarchy: null },
  errors: [{ message: 'Permission checks are temporarily unavailable.', extensions: { code: 'PERMISSION_RATE_LIMITED', retryable: true } }],
};

const ANSWERS = {
  jiraWorkItemHierarchy: connection('jiraWorkItemHierarchy', {
    key: 'PAY-12', summary: 'Partner launch', webUrl: 'https://x/browse/PAY-12', status: { name: 'To Do' },
  }),
  jiraWorkItemLinkedExternalPullRequests: connection('jiraWorkItemLinkedExternalPullRequests', {
    title: 'REST refund endpoint', url: 'https://github.com/x/y/pull/42', status: 'OPEN',
  }),
  jiraWorkItemLinkedExternalDeployments: connection('jiraWorkItemLinkedExternalDeployments', {
    displayName: '#7', state: 'SUCCESSFUL', url: 'https://bitbucket.org/x/y/deployments/7', environment: { displayName: 'Production', type: 'PRODUCTION' },
  }),
  jiraWorkItemGoals: connection('jiraWorkItemGoals', { key: 'GOAL-3', name: 'Ship payments v2' }),
  confluencePageContributors: connection('confluencePageContributors', { accountId: 'a1', name: 'Priya' }),
};

/** A fake graph. `script` overrides the answers for a field, one per call. */
function setup(script = {}, options = {}) {
  const calls = [];
  const clock = { time: 0 };
  const query = async (text, variables) => {
    const field = Object.keys(ANSWERS).find((name) => text.includes(`${name}(`));
    calls.push({ field, text, variables });
    clock.time += options.callMs ?? 100;
    const next = script[field]?.length ? script[field].shift() : ANSWERS[field];
    if (next instanceof Error) throw next;
    return next;
  };
  const radius = createBlastRadius({
    query,
    now: () => clock.time,
    sleep: async (ms) => { clock.time += ms; },
    budgetMs: options.budgetMs ?? 15000,
  });
  return { radius, calls, clock };
}

const ask = { cloudId: 'c1', issueId: '10001', pageId: '99' };

test('gathers linked work, code, deployments, goals and the people behind the decision', async () => {
  const { radius } = setup();
  const { reach, ...found } = await radius(ask);
  assert.deepEqual(found, {
    linked: [{ key: 'PAY-12', summary: 'Partner launch', status: 'To Do', url: 'https://x/browse/PAY-12' }],
    pulls: [{ title: 'REST refund endpoint', status: 'open', url: 'https://github.com/x/y/pull/42' }],
    deployments: [{ name: '#7', state: 'successful', environment: 'Production', production: true, url: 'https://bitbucket.org/x/y/deployments/7' }],
    goals: [{ key: 'GOAL-3', name: 'Ship payments v2' }],
    people: [{ name: 'Priya' }],
    incomplete: [],
  });
  assert.equal(reach.stage, 'live');
});

test('asks about the issue and the page by their ARIs, with named operations', async () => {
  const { radius, calls } = setup();
  await radius(ask);
  const id = (field) => calls.find((c) => c.field === field).variables.id;
  assert.equal(id('jiraWorkItemHierarchy'), 'ari:cloud:jira:c1:issue/10001');
  assert.equal(id('confluencePageContributors'), 'ari:cloud:confluence:c1:page/99');
  assert.ok(calls.every((c) => /^query ripple_[A-Za-z]{4,}\(/.test(c.text)));
});

test('tries again when the graph says it is rate limited', async () => {
  const { radius, calls } = setup({ jiraWorkItemHierarchy: [rateLimited, rateLimited] });
  const result = await radius(ask);
  assert.equal(result.linked[0].key, 'PAY-12');
  assert.deepEqual(result.incomplete, []);
  assert.equal(calls.filter((c) => c.field === 'jiraWorkItemHierarchy').length, 3);
});

test('a source that keeps failing is reported as incomplete, not as empty', async () => {
  const { radius } = setup({ jiraWorkItemHierarchy: Array(10).fill(rateLimited) });
  const result = await radius(ask);
  assert.deepEqual(result.incomplete, ['linked work']);
  assert.equal(result.people[0].name, 'Priya');
});

test('an error that will not go away is not retried', async () => {
  const refused = { data: null, errors: [{ message: 'No', extensions: { classification: 'ValidationError' } }] };
  const { radius, calls } = setup({ jiraWorkItemGoals: [refused] });
  const result = await radius(ask);
  assert.deepEqual(result.incomplete, ['goals']);
  assert.equal(calls.filter((c) => c.field === 'jiraWorkItemGoals').length, 1);
});

test('a call that throws only loses its own source', async () => {
  const { radius } = setup({ jiraWorkItemLinkedExternalPullRequests: [new Error('network')] });
  const result = await radius(ask);
  assert.deepEqual(result.incomplete, ['pull requests']);
  assert.equal(result.goals.length, 1);
});

test('stops asking once the time budget is used up', async () => {
  const { radius, calls } = setup({}, { callMs: 3000, budgetMs: 5000 });
  const result = await radius(ask);
  assert.equal(calls.length, 2);
  assert.deepEqual(result.incomplete, ['deployments', 'people', 'goals']);
});

test('skips people when the decision page is unknown', async () => {
  const { radius, calls } = setup();
  const result = await radius({ cloudId: 'c1', issueId: '10001' });
  assert.deepEqual(result.people, []);
  assert.ok(!calls.some((c) => c.field === 'confluencePageContributors'));
});

test('refuses to build a query from IDs that are not IDs', async () => {
  const { radius, calls } = setup();
  await assert.rejects(radius({ cloudId: 'c1', issueId: '1/../2' }), /issue/);
  await assert.rejects(radius({ cloudId: 'c1', issueId: '1', pageId: 'abc' }), /page/);
  await assert.rejects(radius({ issueId: '1' }), /site/);
  assert.equal(calls.length, 0);
});

test('drops links that are not https and people with no name', async () => {
  const { radius } = setup({
    jiraWorkItemLinkedExternalPullRequests: [connection('jiraWorkItemLinkedExternalPullRequests', { title: 'Odd', url: 'javascript:alert(1)', status: 'MERGED' })],
    confluencePageContributors: [connection('confluencePageContributors', { accountId: 'a1', name: 'Priya' }, { accountId: 'a1', name: 'Priya' }, { accountId: 'a2', name: null })],
  });
  const result = await radius(ask);
  assert.deepEqual(result.pulls, [{ title: 'Odd', status: 'merged', url: null }]);
  assert.deepEqual(result.people, [{ name: 'Priya' }]);
});

const change = (pageId, key, status = 'open') => ({ pageId, impacts: [{ key, id: '10001', status }] });

test('for Rovo and MCP, looks from the newest change that still affects the issue', async () => {
  const asked = [];
  const radius = async (ids) => {
    asked.push(ids);
    return { linked: [] };
  };
  const changes = [change('1', 'PAY-1', 'dismissed'), change('2', 'PAY-9'), change('3', 'PAY-1'), change('4', 'PAY-1')];
  assert.deepEqual(await blastForIssue(radius, { changes, issueKey: 'PAY-1', cloudId: 'c1' }), { linked: [] });
  assert.deepEqual(asked, [{ cloudId: 'c1', issueId: '10001', pageId: '3' }]);
});

test('for Rovo and MCP, asks the graph nothing about an issue with no live impact', async () => {
  const radius = async () => assert.fail('should not be called');
  const changes = [change('1', 'PAY-1', 'dismissed')];
  assert.equal(await blastForIssue(radius, { changes, issueKey: 'PAY-1', cloudId: 'c1' }), null);
  assert.equal(await blastForIssue(radius, { changes, issueKey: 'PAY-2', cloudId: 'c1' }), null);
});

test('a thrown rate limit is retried too, since the UI bridge may reject instead of returning errors', async () => {
  const { radius, calls } = setup({ jiraWorkItemHierarchy: [new Error('PERMISSION_RATE_LIMITED: retry after a short delay')] });
  const result = await radius(ask);
  assert.equal(result.linked[0].key, 'PAY-12');
  assert.equal(calls.filter((c) => c.field === 'jiraWorkItemHierarchy').length, 2);
});

test('a source that stays rate limited does not use up the time the others need', async () => {
  const { radius } = setup({ jiraWorkItemLinkedExternalPullRequests: Array(30).fill(rateLimited) }, { budgetMs: 4000 });
  const result = await radius(ask);
  assert.deepEqual(result.incomplete, ['pull requests']);
  assert.equal(result.goals.length, 1);
  assert.equal(result.people.length, 1);
});

test('a source the graph will not return can come from a fallback read', async () => {
  const links = [{ key: 'PAY-12', summary: 'Partner launch', status: 'To Do', url: null }];
  const asked = [];
  const radius = createBlastRadius({
    query: async () => rateLimited,
    sleep: async () => {},
    fallback: { linked: async (ids) => { asked.push(ids.issueId); return links; } },
  });
  const result = await radius(ask);
  assert.deepEqual(result.linked, links);
  assert.deepEqual(asked, ['10001']);
  assert.deepEqual(result.incomplete, ['pull requests', 'deployments', 'people', 'goals']);
});

test('a fallback that also fails leaves the source reported as incomplete', async () => {
  const radius = createBlastRadius({
    query: async () => rateLimited,
    sleep: async () => {},
    fallback: { linked: async () => { throw new Error('Jira down'); } },
  });
  assert.ok((await radius(ask)).incomplete.includes('linked work'));
});

test('links are encoded, because Bitbucket puts braces in them and Rovo then cannot render the link', async () => {
  const { radius } = setup({
    jiraWorkItemLinkedExternalPullRequests: [connection('jiraWorkItemLinkedExternalPullRequests', {
      title: 'PR', status: 'OPEN', url: 'https://bitbucket.org/{6a48afe0}/{98fbdf21}/pull-requests/1',
    })],
  });
  assert.equal((await radius(ask)).pulls[0].url, 'https://bitbucket.org/%7B6a48afe0%7D/%7B98fbdf21%7D/pull-requests/1');
});

test('the blast radius of an issue counts how far its reported code got', async () => {
  const { blastForIssue } = await import('../src/core/blast.js');
  const radius = async () => ({ reach: { stage: 'none', label: 'No code linked yet' } });
  const code = { stage: 'live', environment: 'Production' };
  const changes = [{ pageId: '7', impacts: [{ key: 'OB-3', id: '3', status: 'open', code }] }];
  const result = await blastForIssue(radius, { changes, issueKey: 'OB-3', cloudId: 'abc' });
  assert.equal(result.reach.label, 'Live in production');
});
