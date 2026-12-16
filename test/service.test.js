import test from 'node:test';
import assert from 'node:assert/strict';
import { createService } from '../src/service.js';

const doc = (value) => ({
  type: 'doc',
  content: [{ type: 'decisionList', content: [{ type: 'decisionItem', attrs: { localId: 'd1' }, content: [{ type: 'text', text: value }] }] }],
});

/** Jira and Confluence are shared; each installation gets its own storage. */
function setup() {
  const versions = { 1: 'Use REST for the payments API', 2: 'Use gRPC for the payments API' };
  const state = { current: 2, comments: [], hidden: new Set(), pageHidden: false, failSearch: false, failComment: false };
  const properties = new Map();
  const issue = (key) => ({ id: `100${key.slice(-1)}`, key, summary: 'REST payments API work', issueStatus: 'To Do', entries: structuredClone(properties.get(key) ?? []) });
  const page = (version) => {
    const v = version ?? state.current;
    return { title: 'Payments design', version: v, url: 'https://x/wiki/pages/99', doc: doc(versions[v]) };
  };
  const write = async (key, entries) => properties.set(key, structuredClone(entries));
  const api = {
    getPage: async (id, version) => page(version),
    userPage: async (id, version) => (state.pageHidden ? null : page(version)),
    searchIssues: async () => {
      if (state.failSearch) throw new Error('search down');
      return ['PAY-1', 'PAY-2'].map((key) => ({ key, fields: { summary: 'REST payments API work' } }));
    },
    taggedIssues: async () => [...properties].filter(([, e]) => e.length).map(([key]) => key),
    readImpacts: async (key) => structuredClone(properties.get(key) ?? []),
    writeImpacts: write,
    userWriteImpacts: write,
    userIssue: async (key) => (state.hidden.has(key) ? null : issue(key)),
    userImpactedIssues: async () => [...properties.keys()].filter((k) => !state.hidden.has(k)).map(issue),
    addComment: async (key) => {
      if (state.failComment) throw new Error('comment refused');
      state.comments.push(key);
    },
  };
  const install = () => {
    const snapshots = new Map();
    const impacted = new Map();
    const store = {
      getSnapshot: async (id) => snapshots.get(id),
      saveSnapshot: async (id, s) => snapshots.set(id, s),
      getImpacted: async (p, d) => impacted.get(`${p}:${d}`),
      saveImpacted: async (p, d, keys) => impacted.set(`${p}:${d}`, keys),
      getSample: async () => undefined,
    };
    return { service: createService({ api, store }), snapshots };
  };
  return { ...install(), install, state, versions, properties };
}

test('uses the previous version as baseline the first time, and only records once', async () => {
  const { service } = setup();
  const [change] = await service.analyzePage('99');
  assert.deepEqual(change.impacts.map((i) => i.key), ['PAY-1', 'PAY-2']);
  assert.deepEqual(await service.analyzePage('99'), []);
});

test('another installation sees the same impacts without sharing storage', async () => {
  const { service, install } = setup();
  await service.analyzePage('99');
  const [seen] = await install().service.listForViewer({ issueKey: 'PAY-1' });
  assert.equal(seen.before, 'Use REST for the payments API');
  assert.equal(seen.after, 'Use gRPC for the payments API');
  assert.deepEqual(seen.impacts.map((i) => i.key), ['PAY-1']);
});

test('keeps decision text off the Jira issue', async () => {
  const { service, properties } = setup();
  await service.analyzePage('99');
  assert.doesNotMatch(JSON.stringify([...properties]), /Use (REST|gRPC) for/);
});

test('retries after a failed search instead of losing the change', async () => {
  const { service, state, snapshots } = setup();
  state.failSearch = true;
  await assert.rejects(service.analyzePage('99'));
  assert.equal(snapshots.size, 0);
  state.failSearch = false;
  assert.equal((await service.analyzePage('99')).length, 1);
});

test('hides what the viewer cannot see and refuses to act on it', async () => {
  const { service, state } = setup();
  const [{ changeId }] = await service.analyzePage('99');
  state.hidden.add('PAY-2');
  const [seen] = await service.listForViewer();
  assert.deepEqual(seen.impacts.map((i) => i.key), ['PAY-1']);
  await assert.rejects(service.decide({ changeId, issueKey: 'PAY-2', verdict: 'confirmed' }), /access/);
  state.pageHidden = true;
  assert.deepEqual(await service.listForViewer(), []);
  await assert.rejects(service.decide({ changeId, issueKey: 'PAY-1', verdict: 'confirmed' }), /access/);
  assert.equal(state.comments.length, 0);
});

test('comments once on confirm and never on dismiss', async () => {
  const { service, state } = setup();
  const [{ changeId }] = await service.analyzePage('99');
  await service.decide({ changeId, issueKey: 'PAY-1', verdict: 'confirmed' });
  await service.decide({ changeId, issueKey: 'PAY-1', verdict: 'confirmed' });
  await service.decide({ changeId, issueKey: 'PAY-2', verdict: 'dismissed' });
  assert.deepEqual(state.comments, ['PAY-1']);
});

test('stays open for another try when the comment fails', async () => {
  const { service, state } = setup();
  const [{ changeId }] = await service.analyzePage('99');
  state.failComment = true;
  await assert.rejects(service.decide({ changeId, issueKey: 'PAY-1', verdict: 'confirmed' }), /refused/);
  const [seen] = await service.listForViewer({ issueKey: 'PAY-1' });
  assert.equal(seen.impacts[0].status, 'open');
});

test('analysing again elsewhere keeps a verdict', async () => {
  const { service, install } = setup();
  const [{ changeId }] = await service.analyzePage('99');
  await service.decide({ changeId, issueKey: 'PAY-1', verdict: 'dismissed' });
  const other = install().service;
  await other.analyzePage('99');
  const [seen] = await other.listForViewer({ issueKey: 'PAY-1' });
  assert.equal(seen.impacts[0].status, 'dismissed');
});

test('a newer change replaces the older one', async () => {
  const { service, state, versions } = setup();
  const [first] = await service.analyzePage('99');
  versions[3] = 'Use GraphQL for the payments API';
  state.current = 3;
  await service.analyzePage('99');
  const listed = await service.listForViewer();
  assert.ok(listed.every((c) => c.version === 3));
  await assert.rejects(
    service.decide({ changeId: first.changeId, issueKey: 'PAY-1', verdict: 'confirmed' }),
    /changed again/,
  );
});

test('each affected issue carries its ID, which Teamwork Graph is asked by', async () => {
  const { service } = setup();
  await service.analyzePage('99');
  const [seen] = await service.listForViewer();
  assert.deepEqual(seen.impacts.map((i) => [i.key, i.id]), [['PAY-1', '1001'], ['PAY-2', '1002']]);
});

/** The Online Boutique change, with issues that only the extra searches can find. */
function carts({ failExtra = false } = {}) {
  const texts = { 1: 'Store shopping carts in Redis', 2: 'Store shopping carts in PostgreSQL' };
  const code = (name, files, stage, calls = []) => ({
    stage,
    environment: stage === 'live' ? 'Production' : '',
    uses: ['redis'],
    touches: [{ name, uses: calls.length ? [] : ['redis'], about: calls.length ? [] : ['cart'], calls, files, words: ['cart'] }],
  });
  const all = {
    'OB-1': { summary: 'Expire abandoned shopping carts in Redis', status: 'new' },
    'OB-2': { summary: 'Add failover', status: 'done', code: code('cartservice', ['terraform/memorystore.tf'], 'live') },
    'OB-3': { summary: 'Speed up checkout', status: 'indeterminate', code: code('checkoutservice', ['src/checkoutservice/basket.go'], 'review', [{ name: 'cartservice', uses: ['redis'], about: ['cart'] }]) },
    'OB-4': { summary: 'Move shopping carts off Redis snapshots', status: 'done' },
  };
  const found = (key) => ({
    key,
    fields: { summary: all[key].summary, status: { statusCategory: { key: all[key].status } } },
    properties: all[key].code ? { 'ripple-code': all[key].code } : {},
  });
  const queries = [];
  const properties = new Map();
  const comments = [];
  const issue = (key) => ({ id: key.slice(3), key, summary: all[key].summary, issueStatus: '', entries: structuredClone(properties.get(key) ?? []), code: all[key].code });
  const write = async (key, entries) => properties.set(key, structuredClone(entries));
  const page = (v = 2) => ({ title: 'Cart storage', version: v, url: 'https://x/wiki/pages/7', doc: doc(texts[v]) });
  const api = {
    getPage: async (id, version) => page(version),
    userPage: async (id, version) => page(version),
    searchIssues: async (jql) => {
      queries.push(jql);
      if (jql.includes('rippleUses')) {
        if (failExtra) throw new Error('field not indexed');
        return ['OB-2', 'OB-3'].map(found);
      }
      if (jql.includes('development[pullrequests]')) {
        if (failExtra) throw new Error('no development field');
        return ['OB-4'].map(found);
      }
      return ['OB-1'].map(found);
    },
    taggedIssues: async () => [],
    readImpacts: async (key) => structuredClone(properties.get(key) ?? []),
    writeImpacts: write,
    userWriteImpacts: write,
    userIssue: async (key) => issue(key),
    userImpactedIssues: async () => [...properties.keys()].map(issue),
    addComment: async (key, change) => comments.push({ key, change }),
  };
  const store = {
    getSnapshot: async () => undefined,
    saveSnapshot: async () => {},
    getImpacted: async () => undefined,
    saveImpacted: async () => {},
    getSample: async () => undefined,
  };
  return { service: createService({ api, store, log: () => {} }), queries, comments };
}

test('looks at finished work that shipped code, and at work found only by its code', async () => {
  const { service } = carts();
  const [change] = await service.analyzePage('7');
  assert.deepEqual(change.impacts.map((i) => i.key).sort(), ['OB-1', 'OB-2', 'OB-3', 'OB-4']);
});

test('asks Jira for tickets whose code uses the dropped technology', async () => {
  const { service, queries } = carts();
  await service.analyzePage('7');
  assert.ok(queries.includes('rippleUses in ("redis")'));
  assert.ok(queries.some((q) => q.startsWith('statusCategory = Done AND development[pullrequests].all > 0 AND (')));
});

test('a site without code context or development data still gets the word matches', async () => {
  const { service } = carts({ failExtra: true });
  const [change] = await service.analyzePage('7');
  assert.deepEqual(change.impacts.map((i) => i.key), ['OB-1']);
});

test('each impact says what to do, from its code and how far it got', async () => {
  const { service } = carts();
  await service.analyzePage('7');
  const [seen] = await service.listForViewer();
  const byKey = Object.fromEntries(seen.impacts.map((i) => [i.key, i]));
  assert.equal(byKey['OB-2'].decision.action, 'Plan a migration');
  assert.deepEqual(byKey['OB-2'].code, {
    kind: 'direct', tech: 'redis', path: ['cartservice', 'redis'], files: ['terraform/memorystore.tf'], stage: 'live', environment: 'Production',
  });
  assert.equal(byKey['OB-3'].decision.action, 'Re-test before merging');
  assert.equal(byKey['OB-1'].decision.action, 'Read the ticket');
  assert.equal(byKey['OB-1'].code, null);
});

test('the confirmation comment carries what to do', async () => {
  const { service, comments } = carts();
  const [{ changeId }] = await service.analyzePage('7');
  await service.decide({ changeId, issueKey: 'OB-2', verdict: 'confirmed' });
  assert.equal(comments[0].change.decision.action, 'Plan a migration');
});
