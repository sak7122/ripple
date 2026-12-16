import test from 'node:test';
import assert from 'node:assert/strict';
import { extractDecisions } from '../src/core/decisions.js';
import { createSample, SAMPLE } from '../src/sample.js';
import { createService } from '../src/service.js';

/** Fake Confluence and Jira that keep what the sample button creates. */
function setup() {
  const state = { indexed: true, pages: new Map(), issues: new Map(), properties: new Map(), code: new Map(), edits: 0, searches: [], links: [], failLink: false, failCode: false };
  const page = (id, version) => {
    const versions = state.pages.get(id);
    if (!versions) return null;
    const v = version ?? versions.docs.length;
    return { title: versions.title, version: v, url: `https://x/wiki/spaces/S/pages/${id}`, doc: versions.docs[v - 1] };
  };
  const asSearchHit = ([key, fields]) => ({ key, fields, properties: { 'ripple-code': state.code.get(key) } });
  const api = {
    writeCode: async (key, code) => {
      if (state.failCode) throw new Error('property refused');
      state.code.set(key, structuredClone(code));
    },
    userImpactedIssues: async () => [...state.properties].map(([key, entries]) => ({
      id: key.split('-')[1], key, summary: state.issues.get(key).summary, issueStatus: 'To Do', entries: structuredClone(entries), code: state.code.get(key),
    })),
    userSpaces: async () => [{ id: '7', key: 'S', name: 'Team' }],
    userProjects: async () => [{ key: 'PAY', name: 'Payments' }],
    createUserPage: async (spaceId, title, doc) => {
      const id = String(500 + state.pages.size);
      state.pages.set(id, { title, docs: [structuredClone(doc)] });
      return { id, url: `https://x/wiki/spaces/S/pages/${id}` };
    },
    updateUserPage: async (id, { version, doc }) => {
      const versions = state.pages.get(id);
      assert.equal(version, versions.docs.length + 1);
      versions.docs.push(structuredClone(doc));
      state.edits += 1;
    },
    userIssueType: async () => '10001',
    createUserIssue: async (project, type, summary, description) => {
      const key = `${project}-${state.issues.size + 1}`;
      state.issues.set(key, { summary, description, status: { name: 'To Do' } });
      return key;
    },
    userBlockIssue: async (blocker, blocked) => {
      if (state.failLink) throw new Error('no Blocks link type');
      state.links.push(`${blocker} blocks ${blocked}`);
    },
    getPage: async (id, version) => page(id, version),
    userPage: async (id, version) => page(id, version),
    searchIssues: async (jql) => {
      if (jql.startsWith('issuekey in')) return state.indexed ? [...state.issues].map(asSearchHit) : [];
      state.searches.push(jql);
      return [...state.issues].map(asSearchHit);
    },
    taggedIssues: async () => [...state.properties].filter(([, e]) => e.length).map(([key]) => key),
    readImpacts: async (key) => structuredClone(state.properties.get(key) ?? []),
    writeImpacts: async (key, entries) => state.properties.set(key, structuredClone(entries)),
  };
  const kept = new Map();
  const store = {
    getSnapshot: async (id) => kept.get(`page:${id}`),
    saveSnapshot: async (id, s) => kept.set(`page:${id}`, s),
    getImpacted: async (p, d) => kept.get(`decision:${p}:${d}`),
    saveImpacted: async (p, d, keys) => kept.set(`decision:${p}:${d}`, keys),
    getSample: async (id) => kept.get(`sample:${id}`),
    saveSample: async (id, s) => kept.set(`sample:${id}`, s),
  };
  const service = createService({ api, store });
  return { sample: createSample({ api, store, service }), service, api, state, page };
}

/** An open issue that was already on the site and matches the sample decision. */
function addBystander(state, key, protocol = 'REST') {
  state.issues.set(key, { summary: `Add ${protocol} endpoint for payments API refunds`, status: { name: 'To Do' } });
}

test('the sample flags the two issues that follow the old decision, and not the unrelated one', async () => {
  const { sample, state, page } = setup();
  const loaded = await sample.load({ spaceId: '7', projectKey: 'PAY' });
  assert.deepEqual(loaded.issueKeys, ['PAY-1', 'PAY-2', 'PAY-3', 'PAY-4']);
  assert.equal(extractDecisions(page(loaded.pageId).doc)[0].text, SAMPLE.before);

  const outcome = await sample.change({ pageId: loaded.pageId });
  assert.equal(outcome.ready, true);
  assert.deepEqual(outcome.found, ['PAY-1', 'PAY-2']);
  assert.equal(extractDecisions(page(loaded.pageId).doc)[0].text, SAMPLE.after);
  assert.equal(state.properties.get('PAY-1')[0].level, 'likely');
  assert.ok(state.properties.get('PAY-1')[0].evidence.includes('Links to the decision page'));
});

test('the sample never flags issues it did not create', async () => {
  const { sample, state } = setup();
  const { pageId, issueKeys } = await sample.load({ spaceId: '7', projectKey: 'PAY' });
  addBystander(state, 'PAY-99');
  addBystander(state, 'OPS-1');

  await sample.change({ pageId });
  const flagged = [...state.properties].filter(([, entries]) => entries.length).map(([key]) => key);
  assert.deepEqual(flagged.sort(), issueKeys.slice(0, 2));
});

test('a later edit of a sample page stays limited to its own issues', async () => {
  const { sample, service, api, state, page } = setup();
  const { pageId, issueKeys } = await sample.load({ spaceId: '7', projectKey: 'PAY' });
  await sample.change({ pageId });
  addBystander(state, 'PAY-99', 'gRPC');

  const current = page(pageId);
  const doc = structuredClone(current.doc);
  doc.content[1].content[0].content[0].text = 'Use GraphQL for the payments API';
  await api.updateUserPage(pageId, { version: current.version + 1, doc });
  const changes = await service.analyzePage(pageId);

  assert.equal(changes.length, 1);
  assert.ok(changes[0].impacts.every((i) => issueKeys.includes(i.key)));
  assert.equal(state.properties.get('PAY-99'), undefined);
});

test('the search for a sample page is limited to its project, so a busy site cannot crowd it out', async () => {
  const { sample, state } = setup();
  const { pageId } = await sample.load({ spaceId: '7', projectKey: 'PAY' });
  await sample.change({ pageId });
  assert.equal(state.searches.length, 1);
  assert.match(state.searches[0], /^project = "PAY" AND statusCategory != Done AND /);
});

test('waits for Jira to index the new issues before changing the decision', async () => {
  const { sample, state } = setup();
  const { pageId } = await sample.load({ spaceId: '7', projectKey: 'PAY' });
  state.indexed = false;
  assert.deepEqual(await sample.change({ pageId }), { ready: false });
  assert.equal(state.edits, 0);
  state.indexed = true;
  assert.equal((await sample.change({ pageId })).ready, true);
});

test('only edits a page the sample made, and only once', async () => {
  const { sample, state } = setup();
  await assert.rejects(sample.change({ pageId: '999' }), /only edits pages its sample button made/);
  await assert.rejects(sample.change({ pageId: '1 OR 1=1' }), /Unknown sample page/);
  const { pageId } = await sample.load({ spaceId: '7', projectKey: 'PAY' });
  await sample.change({ pageId });
  await assert.rejects(sample.change({ pageId }), /already changed/);
  assert.equal(state.edits, 1);
});

test('refuses a space or project it cannot use', async () => {
  const { sample, state } = setup();
  await assert.rejects(sample.load({ spaceId: 'abc', projectKey: 'PAY' }), /Pick a Confluence space/);
  await assert.rejects(sample.load({ spaceId: '7', projectKey: 'pay" OR 1' }), /Pick a Jira project/);
  assert.equal(state.pages.size, 0);
});

test('the sample makes later work wait on a flagged issue, so there is a blast radius to see', async () => {
  const { sample, state } = setup();
  await sample.load({ spaceId: '7', projectKey: 'PAY' });
  assert.deepEqual(state.links, ['PAY-1 blocks PAY-4']);
});

test('the sample still loads on a site with no Blocks link type', async () => {
  const { sample, state } = setup();
  state.failLink = true;
  const { pageId, issueKeys } = await sample.load({ spaceId: '7', projectKey: 'PAY' });
  assert.equal(issueKeys.length, 4);
  assert.equal((await sample.change({ pageId })).ready, true);
});

test('a judge sees what Ripple says about code, without connecting a code host', async () => {
  const { sample, service } = setup();
  const { pageId } = await sample.load({ spaceId: '7', projectKey: 'PAY' });
  await sample.change({ pageId });
  const [seen] = await service.listForViewer();
  const actions = Object.fromEntries(seen.impacts.map((i) => [i.key, i.decision.action]));
  assert.deepEqual(actions, { 'PAY-1': 'Hold the merge', 'PAY-2': 'Plan a migration' });
});

test('the made-up code is labelled as sample wherever it is shown', async () => {
  const { sample, service } = setup();
  const { pageId } = await sample.load({ spaceId: '7', projectKey: 'PAY' });
  await sample.change({ pageId });
  const [seen] = await service.listForViewer();
  for (const impact of seen.impacts) {
    assert.match(impact.code.path[0], /\(sample\)/);
    assert.ok(impact.code.files.every((file) => file.startsWith('sample/')));
  }
});

test('only the two flagged sample issues get code data', async () => {
  const { sample, state } = setup();
  await sample.load({ spaceId: '7', projectKey: 'PAY' });
  assert.deepEqual([...state.code.keys()], ['PAY-1', 'PAY-2']);
});

test('the sample still works where Ripple cannot save code data', async () => {
  const { sample, state } = setup();
  state.failCode = true;
  const { pageId } = await sample.load({ spaceId: '7', projectKey: 'PAY' });
  assert.deepEqual((await sample.change({ pageId })).found, ['PAY-1', 'PAY-2']);
});
