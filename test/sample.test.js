import test from 'node:test';
import assert from 'node:assert/strict';
import { extractDecisions } from '../src/core/decisions.js';
import { createSample, SAMPLE } from '../src/sample.js';
import { createService } from '../src/service.js';

/** Fake Confluence and Jira that keep what the sample button creates. */
function setup() {
  const state = { indexed: true, pages: new Map(), issues: new Map(), properties: new Map(), edits: 0 };
  const page = (id, version) => {
    const versions = state.pages.get(id);
    if (!versions) return null;
    const v = version ?? versions.docs.length;
    return { title: versions.title, version: v, url: `https://x/wiki/spaces/S/pages/${id}`, doc: versions.docs[v - 1] };
  };
  const asSearchHit = ([key, fields]) => ({ key, fields });
  const api = {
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
    getPage: async (id, version) => page(id, version),
    userPage: async (id, version) => page(id, version),
    searchIssues: async (jql) => {
      if (jql.startsWith('issuekey in')) return state.indexed ? [...state.issues].map(asSearchHit) : [];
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
  return { sample: createSample({ api, store, service }), state, page };
}

test('the sample flags the two issues that follow the old decision, and not the unrelated one', async () => {
  const { sample, state, page } = setup();
  const loaded = await sample.load({ spaceId: '7', projectKey: 'PAY' });
  assert.deepEqual(loaded.issueKeys, ['PAY-1', 'PAY-2', 'PAY-3']);
  assert.equal(extractDecisions(page(loaded.pageId).doc)[0].text, SAMPLE.before);

  const outcome = await sample.change({ pageId: loaded.pageId });
  assert.equal(outcome.ready, true);
  assert.deepEqual(outcome.found, ['PAY-1', 'PAY-2']);
  assert.equal(extractDecisions(page(loaded.pageId).doc)[0].text, SAMPLE.after);
  assert.equal(state.properties.get('PAY-1')[0].level, 'likely');
  assert.ok(state.properties.get('PAY-1')[0].evidence.includes('Links to the decision page'));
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
