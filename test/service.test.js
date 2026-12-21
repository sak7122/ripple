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
  const state = { current: 2, comments: [], hidden: new Set(), done: new Set(), pageHidden: false, failSearch: false, failComment: false };
  const properties = new Map();
  const issue = (key) => ({ id: `100${key.slice(-1)}`, key, summary: 'REST payments API work', issueStatus: 'To Do', done: state.done.has(key), entries: structuredClone(properties.get(key) ?? []) });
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

/** A decision page that can really be edited, for the demo reset. */
function take({ demoPages = ['7'], failEdit = false } = {}) {
  const texts = { 1: 'Store shopping carts in Redis', 2: 'Store shopping carts in PostgreSQL' };
  const state = { current: 2, deleted: [] };
  const properties = new Map([['OTHER-1', [{ pageId: '8', decisionId: 'd9' }]]]);
  const snapshots = new Map();
  const impacted = new Map();
  const page = (v = state.current) => ({ title: 'Cart storage', version: v, url: 'https://x/wiki/pages/7', doc: doc(texts[v]) });
  const issue = (key) => ({ id: '1', key, summary: 'Expire abandoned shopping carts in Redis', issueStatus: '', entries: structuredClone(properties.get(key) ?? []) });
  const write = async (key, entries) => properties.set(key, structuredClone(entries));
  const api = {
    getPage: async (id, version) => page(version),
    userPage: async (id, version) => page(version),
    updateUserPage: async (id, { version, doc: next }) => {
      if (failEdit) throw new Error('edit refused');
      assert.equal(version, state.current + 1);
      texts[version] = next.content[0].content[0].content[0].text;
      state.current = version;
    },
    searchIssues: async (jql) => (jql.includes('rippleUses') || jql.includes('development') ? [] : [{ key: 'OB-1', fields: { summary: 'Expire abandoned shopping carts in Redis' } }]),
    taggedIssues: async () => [],
    readImpacts: async (key) => structuredClone(properties.get(key) ?? []),
    writeImpacts: write,
    userWriteImpacts: write,
    userIssue: async (key) => issue(key),
    userImpactedIssues: async (id) => [...properties].filter(([, e]) => e.some((x) => x.pageId === id)).map(([key]) => issue(key)),
    addComment: async () => '5001',
    userDeleteComment: async (key, id) => state.deleted.push([key, id]),
  };
  const store = {
    getSnapshot: async (id) => snapshots.get(id),
    saveSnapshot: async (id, s) => snapshots.set(id, s),
    getImpacted: async (p, d) => impacted.get(`${p}:${d}`),
    saveImpacted: async (p, d, keys) => impacted.set(`${p}:${d}`, keys),
    getSample: async () => undefined,
  };
  const edit = (text) => {
    state.current += 1;
    texts[state.current] = text;
  };
  return { service: createService({ api, store, demoPages }), state, texts, properties, snapshots, edit };
}

test('only demo pages offer a reset', async () => {
  for (const [demoPages, expected] of [[['7'], true], [[], false]]) {
    const { service } = take({ demoPages });
    await service.analyzePage('7');
    const [seen] = await service.listForViewer({ pageId: '7' });
    assert.equal(seen.resettable, expected);
  }
});

test('a reset puts the old wording back and clears what Ripple flagged', async () => {
  const { service, state, texts, properties } = take();
  const [{ changeId }] = await service.analyzePage('7');
  await service.reset({ changeId, pageId: '7' });
  assert.equal(texts[state.current], 'Store shopping carts in Redis');
  assert.deepEqual(await service.listForViewer({ pageId: '7' }), []);
  assert.equal(properties.get('OTHER-1').length, 1);
});

test('the reset itself is not reported as a decision change', async () => {
  const { service } = take();
  const [{ changeId }] = await service.analyzePage('7');
  await service.reset({ changeId, pageId: '7' });
  assert.deepEqual(await service.analyzePage('7'), []);
});

test('the same edit is detected again on the next take, with no old verdict', async () => {
  const { service, edit } = take();
  const [{ changeId }] = await service.analyzePage('7');
  await service.decide({ changeId, issueKey: 'OB-1', verdict: 'dismissed' });
  await service.reset({ changeId, pageId: '7' });
  edit('Store shopping carts in PostgreSQL');
  assert.equal((await service.analyzePage('7')).length, 1);
  const [seen] = await service.listForViewer({ pageId: '7' });
  assert.deepEqual(seen.impacts.map((i) => [i.key, i.status]), [['OB-1', 'open']]);
});

test('a reset removes the comment Ripple posted during the take', async () => {
  const { service, state } = take();
  const [{ changeId }] = await service.analyzePage('7');
  await service.decide({ changeId, issueKey: 'OB-1', verdict: 'confirmed' });
  await service.reset({ changeId, pageId: '7' });
  assert.deepEqual(state.deleted, [['OB-1', '5001']]);
});

test('refuses to reset a page that is not a demo page', async () => {
  const { service, state } = take({ demoPages: [] });
  const [{ changeId }] = await service.analyzePage('7');
  await assert.rejects(service.reset({ changeId, pageId: '7' }), /demo/);
  assert.equal(state.current, 2);
});

test('a refused page edit leaves the take as it was', async () => {
  const { service, snapshots } = take({ failEdit: true });
  const [{ changeId }] = await service.analyzePage('7');
  await assert.rejects(service.reset({ changeId, pageId: '7' }), /edit refused/);
  assert.equal(snapshots.get('7').version, 2);
  assert.equal((await service.listForViewer({ pageId: '7' })).length, 1);
});

test('a decision page that is in the trash is no longer listed', async () => {
  const { api, service } = trashable();
  await service.analyzePage('99');
  assert.equal((await service.listForViewer()).length, 1);
  api.status = 'trashed';
  assert.deepEqual(await service.listForViewer(), []);
});

function trashable() {
  const api = { status: 'current' };
  const texts = { 1: 'Use REST for the payments API', 2: 'Use gRPC for the payments API' };
  const properties = new Map();
  const page = (v = 2) => ({ title: 'Payments design', status: api.status, version: v, url: 'https://x', doc: doc(texts[v]) });
  Object.assign(api, {
    getPage: async (id, version) => page(version),
    userPage: async (id, version) => page(version),
    searchIssues: async () => [{ key: 'PAY-1', fields: { summary: 'REST payments API work' } }],
    taggedIssues: async () => [],
    readImpacts: async (key) => structuredClone(properties.get(key) ?? []),
    writeImpacts: async (key, entries) => properties.set(key, structuredClone(entries)),
    userImpactedIssues: async () => [...properties].map(([key, entries]) => ({ id: '1', key, summary: '', issueStatus: '', entries: structuredClone(entries) })),
  });
  const store = {
    getSnapshot: async () => undefined,
    saveSnapshot: async () => {},
    getImpacted: async () => undefined,
    saveImpacted: async () => {},
    getSample: async () => undefined,
  };
  return { api, service: createService({ api, store }) };
}

/** REST became gRPC and was flagged; `edit` publishes whatever the team writes next. */
async function flagged() {
  const world = setup();
  const [{ changeId }] = await world.service.analyzePage('99');
  const edit = async (text) => {
    world.state.current += 1;
    world.versions[world.state.current] = text;
    await world.service.analyzePage('99');
    return world.service.listForViewer();
  };
  return { ...world, changeId, edit };
}
const statuses = (listed) => listed.flatMap((c) => c.impacts.map((i) => `${i.key} ${i.status}`)).sort();

test('rewording the new decision keeps work flagged against the old one', async () => {
  const { edit } = await flagged();
  const listed = await edit('Use gRPC for the public payments API');
  assert.deepEqual(statuses(listed), ['PAY-1 open', 'PAY-2 open']);
  assert.equal(listed[0].before, 'Use REST for the payments API');
  assert.equal(listed[0].after, 'Use gRPC for the public payments API');
});

test('a verdict survives wording being added to the decision it was given on', async () => {
  const { service, changeId, edit } = await flagged();
  await service.decide({ changeId, issueKey: 'PAY-1', verdict: 'confirmed' });
  await service.decide({ changeId, issueKey: 'PAY-2', verdict: 'dismissed' });
  assert.deepEqual(statuses(await edit('Use gRPC for the public payments API')), ['PAY-1 confirmed', 'PAY-2 dismissed']);
  assert.deepEqual(statuses(await edit('Use gRPC for the public payments API from March')), ['PAY-1 confirmed', 'PAY-2 dismissed']);
});

test('a materially different decision asks for review again', async () => {
  const { service, changeId, edit } = await flagged();
  await service.decide({ changeId, issueKey: 'PAY-1', verdict: 'dismissed' });
  const listed = await edit('Use GraphQL for the payments API');
  assert.deepEqual(statuses(listed), ['PAY-1 open', 'PAY-2 open']);
  assert.equal(listed[0].before, 'Use REST for the payments API');
});

test('putting the old wording back by hand clears the flags', async () => {
  const { edit } = await flagged();
  assert.deepEqual(await edit('Use REST for the payments API'), []);
});

test('deleting the decision after it changed still shows what the work was following', async () => {
  const { edit, versions, state } = await flagged();
  await edit('Use gRPC for the public payments API');
  versions[state.current + 1] = undefined;
  const listed = await edit(undefined);
  assert.deepEqual(statuses(listed), ['PAY-1 open', 'PAY-2 open']);
  assert.equal(listed[0].before, 'Use REST for the payments API');
  assert.equal(listed[0].kind, 'removed');
});

test('the decision wording goes into the comment only when the person ticks the box', async () => {
  for (const [includeWording, expected] of [[undefined, false], [false, false], ['yes', false], [true, true]]) {
    const { service, comments } = carts();
    const [{ changeId }] = await service.analyzePage('7');
    await service.decide({ changeId, issueKey: 'OB-2', verdict: 'confirmed', includeWording });
    assert.equal(comments[0].change.includeWording, expected);
    assert.equal(comments[0].change.pageId, '7');
  }
});

test('the decision page says how many tickets may still follow the old version', async () => {
  const { service } = carts();
  await service.analyzePage('7');
  const banner = await service.bannerFor('7');
  assert.equal(banner.title, '4 tickets may still follow an older version of a decision on this page');
  assert.deepEqual(
    banner.tickets.find((t) => t.key === 'OB-2'),
    { key: 'OB-2', summary: 'Add failover', action: 'Plan a migration' },
  );
});

test('a ticket marked not affected drops out of the banner, and one ticket is singular', async () => {
  const { service, changeId } = await flagged();
  await service.decide({ changeId, issueKey: 'PAY-2', verdict: 'dismissed' });
  const banner = await service.bannerFor('99');
  assert.equal(banner.title, '1 ticket may still follow an older version of a decision on this page');
  assert.deepEqual(banner.tickets.map((t) => t.key), ['PAY-1']);
});

test('there is no banner on a page with nothing flagged, or for someone who cannot see it', async () => {
  const { service, state } = setup();
  assert.equal(await service.bannerFor('99'), null);
  await service.analyzePage('99');
  state.pageHidden = true;
  assert.equal(await service.bannerFor('99'), null);
});

test('the banner is only asked about a real page ID', async () => {
  const { service } = setup();
  assert.equal(await service.bannerFor(undefined), null);
  assert.equal(await service.bannerFor('99 OR 1=1'), null);
});

test('not affected can be undone', async () => {
  const { service, changeId } = await flagged();
  await service.decide({ changeId, issueKey: 'PAY-1', verdict: 'dismissed' });
  await service.decide({ changeId, issueKey: 'PAY-1', verdict: 'undo' });
  assert.deepEqual(statuses(await service.listForViewer()), ['PAY-1 open', 'PAY-2 open']);
});

test('undo does nothing to a confirmed ticket, whose comment is already posted', async () => {
  const { service, changeId } = await flagged();
  await service.decide({ changeId, issueKey: 'PAY-1', verdict: 'confirmed' });
  await service.decide({ changeId, issueKey: 'PAY-1', verdict: 'undo' });
  assert.deepEqual(statuses(await service.listForViewer()), ['PAY-1 confirmed', 'PAY-2 open']);
});

test('a confirmed ticket can be marked resolved, without another comment, and reopened', async () => {
  const { service, state, changeId } = await flagged();
  await service.decide({ changeId, issueKey: 'PAY-1', verdict: 'confirmed' });
  await service.decide({ changeId, issueKey: 'PAY-1', verdict: 'resolved' });
  assert.deepEqual(statuses(await service.listForViewer()), ['PAY-1 resolved', 'PAY-2 open']);
  assert.deepEqual(state.comments, ['PAY-1']);
  await service.decide({ changeId, issueKey: 'PAY-1', verdict: 'undo' });
  assert.deepEqual(statuses(await service.listForViewer()), ['PAY-1 confirmed', 'PAY-2 open']);
});

test('only a confirmed ticket can be marked resolved', async () => {
  const { service, changeId } = await flagged();
  await service.decide({ changeId, issueKey: 'PAY-1', verdict: 'resolved' });
  assert.deepEqual(statuses(await service.listForViewer()), ['PAY-1 open', 'PAY-2 open']);
});

test('a confirmed ticket is resolved once it is moved to done, and not before', async () => {
  const { service, state, changeId } = await flagged();
  await service.decide({ changeId, issueKey: 'PAY-1', verdict: 'confirmed' });
  state.done.add('PAY-1');
  const [done] = await service.listForViewer({ issueKey: 'PAY-1' });
  assert.equal(done.impacts[0].status, 'resolved');
  assert.equal(done.impacts[0].closed, true);
  state.done.delete('PAY-1');
  const [reopened] = await service.listForViewer({ issueKey: 'PAY-1' });
  assert.equal(reopened.impacts[0].status, 'confirmed');
});

test('a ticket nobody has looked at is not resolved by being done', async () => {
  const { service, state } = await flagged();
  state.done.add('PAY-1');
  assert.deepEqual(statuses(await service.listForViewer()), ['PAY-1 open', 'PAY-2 open']);
});

test('a ticket that was already done when it was confirmed stays confirmed', async () => {
  const { service, state, changeId } = await flagged();
  state.done.add('PAY-1');
  await service.decide({ changeId, issueKey: 'PAY-1', verdict: 'confirmed' });
  assert.deepEqual(statuses(await service.listForViewer()), ['PAY-1 confirmed', 'PAY-2 open']);
});

test('that a ticket was already done survives wording being added to the decision', async () => {
  const { service, state, changeId, edit } = await flagged();
  state.done.add('PAY-1');
  await service.decide({ changeId, issueKey: 'PAY-1', verdict: 'confirmed' });
  assert.deepEqual(statuses(await edit('Use gRPC for the public payments API')), ['PAY-1 confirmed', 'PAY-2 open']);
});

test('a resolved ticket drops out of the banner', async () => {
  const { service, changeId } = await flagged();
  await service.decide({ changeId, issueKey: 'PAY-1', verdict: 'confirmed' });
  await service.decide({ changeId, issueKey: 'PAY-1', verdict: 'resolved' });
  const banner = await service.bannerFor('99');
  assert.deepEqual(banner.tickets.map((t) => t.key), ['PAY-2']);
});

/** REST became gRPC on a real page, flagging one ticket. Then more work turns up in Jira. */
async function watching({ sample, title = 'Payments design' } = {}) {
  const versions = { 1: 'Use REST for the payments API', 2: 'Use gRPC for the payments API' };
  const state = { current: 2, status: 'current' };
  const issues = new Map();
  const properties = new Map();
  const add = (key, summary, { created = '2026-12-18T10:00:00.000Z', project = 'PAY', status = 'new', extra = {} } = {}) =>
    issues.set(key, {
      key,
      fields: { summary, created, project: { key: project }, status: { statusCategory: { key: status } } },
      properties: extra,
    });
  add('PAY-1', 'Build REST endpoints for the payments API', { created: '2026-12-10T10:00:00.000Z' });
  const page = (v = state.current) => ({ title, status: state.status, version: v, url: 'https://x/wiki/pages/99', doc: doc(versions[v]) });
  const write = async (key, entries) => properties.set(key, structuredClone(entries));
  const api = {
    getPage: async (id, version) => page(version),
    userPage: async (id, version) => page(version),
    searchIssues: async (jql) => (jql.includes('rippleUses') || jql.includes('development') ? [] : [...issues.values()]),
    taggedIssues: async () => [...properties].filter(([, e]) => e.length).map(([key]) => key),
    flaggedEntries: async () => structuredClone([...properties.values()].flat()),
    appIssue: async (key) => {
      const issue = issues.get(key);
      return issue ? { ...issue, properties: { ...issue.properties, ripple: { entries: structuredClone(properties.get(key) ?? []) } } } : null;
    },
    readImpacts: async (key) => structuredClone(properties.get(key) ?? []),
    writeImpacts: write,
    userWriteImpacts: write,
    userImpactedIssues: async () => [...properties].map(([key, entries]) => ({ id: '1', key, summary: issues.get(key).fields.summary, issueStatus: '', entries: structuredClone(entries) })),
  };
  const snapshots = new Map();
  const impacted = new Map();
  const store = {
    getSnapshot: async (id) => snapshots.get(id),
    saveSnapshot: async (id, s) => snapshots.set(id, s),
    getImpacted: async (p, d) => impacted.get(`${p}:${d}`),
    saveImpacted: async (p, d, keys) => impacted.set(`${p}:${d}`, keys),
    getSample: async () => sample,
  };
  const service = createService({ api, store, now: () => '2026-12-17T10:00:00.000Z' });
  await service.analyzePage('99');
  const edit = async (text) => {
    state.current += 1;
    versions[state.current] = text;
    await service.analyzePage('99');
  };
  return { service, state, versions, properties, add, edit };
}

test('a ticket created after the decision changed is flagged if it follows the old one', async () => {
  const { service, add } = await watching();
  add('PAY-7', 'Add a REST endpoint for invoices to the payments API');
  assert.deepEqual(await service.checkIssue('PAY-7'), ['PAY-7']);
  const [change, ...rest] = await service.listForViewer();
  assert.equal(rest.length, 0);
  assert.equal(change.before, 'Use REST for the payments API');
  assert.deepEqual(change.impacts.map((i) => [i.key, i.status, i.late === true]).sort(), [['PAY-1', 'open', false], ['PAY-7', 'open', true]]);
});

test('a new ticket that does not follow the old decision is left alone', async () => {
  const { service, add, properties } = await watching();
  add('PAY-7', 'Plan the team offsite agenda');
  assert.deepEqual(await service.checkIssue('PAY-7'), []);
  assert.equal(properties.has('PAY-7'), false);
});

test('a ticket already judged for that decision is not flagged again', async () => {
  const { service, properties } = await watching();
  properties.get('PAY-1')[0].status = 'dismissed';
  assert.deepEqual(await service.checkIssue('PAY-1'), []);
  assert.equal(properties.get('PAY-1')[0].status, 'dismissed');
});

test('tickets Ripple made itself are not flagged as new work', async () => {
  const { service, add } = await watching();
  add('PAY-7', 'Add a REST endpoint for invoices to the payments API', { extra: { 'ripple-own': { kind: 'sample' } } });
  assert.deepEqual(await service.checkIssue('PAY-7'), []);
});

test('a decision whose page is in the trash flags nothing new', async () => {
  const { service, add, state } = await watching();
  state.status = 'trashed';
  add('PAY-7', 'Add a REST endpoint for invoices to the payments API');
  assert.deepEqual(await service.checkIssue('PAY-7'), []);
});

test('a decision that has moved on since the flags were recorded is left to the page check', async () => {
  const { service, add, state, versions } = await watching();
  state.current = 3;
  versions[3] = 'Use GraphQL for the payments API';
  add('PAY-7', 'Add a REST endpoint for invoices to the payments API');
  assert.deepEqual(await service.checkIssue('PAY-7'), []);
});

test('an issue that is gone, or a key that is not one, flags nothing', async () => {
  const { service } = await watching();
  assert.deepEqual(await service.checkIssue('PAY-404'), []);
  assert.deepEqual(await service.checkIssue('PAY-1 OR 1=1'), []);
  assert.deepEqual(await service.checkIssue(undefined), []);
});

test('a sample decision catches new tickets in its own project', async () => {
  const { service, add } = await watching({ sample: { projectKey: 'PAY', issueKeys: ['PAY-1'] } });
  add('PAY-7', 'Add a REST endpoint for invoices to the payments API');
  assert.deepEqual(await service.checkIssue('PAY-7'), ['PAY-7']);
});

test('a sample decision never flags work in another project', async () => {
  const { service, add } = await watching({ sample: { projectKey: 'PAY', issueKeys: ['PAY-1'] } });
  add('SHOP-7', 'Add a REST endpoint for invoices to the payments API', { project: 'SHOP' });
  assert.deepEqual(await service.checkIssue('SHOP-7'), []);
});

test('a sample decision never flags work that existed before it changed', async () => {
  const { service, add } = await watching({ sample: { projectKey: 'PAY', issueKeys: ['PAY-1'] } });
  add('PAY-7', 'Add a REST endpoint for invoices to the payments API', { created: '2026-12-01T10:00:00.000Z' });
  assert.deepEqual(await service.checkIssue('PAY-7'), []);
});

test('a sample decision recorded before Ripple kept its project flags nothing new', async () => {
  const { service, add } = await watching({ title: 'Payments API design (Ripple sample 2026-12-16 21:40)' });
  add('PAY-7', 'Add a REST endpoint for invoices to the payments API');
  assert.deepEqual(await service.checkIssue('PAY-7'), []);
});

test('a ticket caught later stays flagged when the sample decision is reworded', async () => {
  const { service, add, edit } = await watching({ sample: { projectKey: 'PAY', issueKeys: ['PAY-1'] } });
  add('PAY-7', 'Add a REST endpoint for invoices to the payments API');
  await service.checkIssue('PAY-7');
  await edit('Use gRPC for the public payments API');
  assert.deepEqual(statuses(await service.listForViewer()), ['PAY-1 open', 'PAY-7 open']);
});

/** A flagged ticket in production, and a Jira that records what is created in it. */
async function migrating({ failLink = false, located, load, explain } = {}) {
  const texts = { 1: 'Store shopping carts in Redis', 2: 'Store shopping carts in PostgreSQL' };
  const state = { current: 2, created: [], links: [], hidden: false, pageHidden: false };
  const properties = new Map();
  const code = {
    stage: 'live', environment: 'Production', uses: ['redis'],
    touches: [{ name: 'cartservice', uses: ['redis'], about: ['cart'], calls: [], files: ['cart.go'], words: ['cart'], ...(located && { spots: located.spots }) }],
    ...(located && { source: located.source }),
  };
  const page = (v = state.current) => ({ title: 'Cart storage', version: v, url: 'https://x.atlassian.net/wiki/spaces/S/pages/7/Cart+storage', doc: doc(texts[v]) });
  const issue = (key) => ({ id: '1', key, summary: 'Add failover', issueStatus: '', entries: structuredClone(properties.get(key) ?? []), code });
  const write = async (key, entries) => properties.set(key, structuredClone(entries));
  const api = {
    getPage: async (id, version) => page(version),
    userPage: async (id, version) => (state.pageHidden ? null : page(version)),
    searchIssues: async (jql) => (jql.includes('rippleUses') ? [{ key: 'OB-2', fields: { summary: 'Add failover' }, properties: { 'ripple-code': code } }] : []),
    taggedIssues: async () => [...properties].filter(([, e]) => e.length).map(([key]) => key),
    readImpacts: async (key) => structuredClone(properties.get(key) ?? []),
    writeImpacts: write,
    userWriteImpacts: write,
    userIssue: async (key) => (state.hidden ? null : issue(key)),
    userImpactedIssues: async () => [...properties.keys()].map(issue),
    userIssueType: async () => '10001',
    createUserIssue: async (project, type, summary, description, kind) => {
      state.created.push({ project, summary, description, kind });
      return `OB-${90 + state.created.length}`;
    },
    userRelateIssues: async (a, b) => {
      if (failLink) throw new Error('no such link type');
      state.links.push([a, b]);
    },
  };
  const snapshots = new Map();
  const store = {
    getSnapshot: async (id) => snapshots.get(id),
    saveSnapshot: async (id, s) => snapshots.set(id, s),
    getImpacted: async () => undefined,
    saveImpacted: async () => {},
    getSample: async () => undefined,
  };
  const service = createService({ api, store, log: () => {}, load, llm: explain });
  const [{ changeId }] = await service.analyzePage('7');
  const edit = async (text) => {
    state.current += 1;
    texts[state.current] = text;
    await service.analyzePage('7');
  };
  return { service, state, changeId, edit };
}

test('a follow-up ticket is made in the same project, linked, and remembered', async () => {
  const { service, state, changeId } = await migrating();
  assert.deepEqual(await service.followUp({ changeId, issueKey: 'OB-2' }), { key: 'OB-91' });
  assert.equal(state.created.length, 1);
  assert.equal(state.created[0].project, 'OB');
  assert.equal(state.created[0].summary, 'Plan a migration: follow-up for OB-2');
  assert.equal(state.created[0].kind, 'followup');
  assert.deepEqual(state.links, [['OB-91', 'OB-2']]);
  const [seen] = await service.listForViewer();
  assert.equal(seen.impacts[0].followUp, 'OB-91');
  assert.equal(seen.impacts[0].status, 'open');
});

test('asking twice gives the same ticket instead of a second one', async () => {
  const { service, state, changeId } = await migrating();
  await service.followUp({ changeId, issueKey: 'OB-2' });
  assert.deepEqual(await service.followUp({ changeId, issueKey: 'OB-2' }), { key: 'OB-91' });
  assert.equal(state.created.length, 1);
});

test('the follow-up ticket carries no decision wording or page title', async () => {
  const { service, state, changeId } = await migrating();
  await service.followUp({ changeId, issueKey: 'OB-2' });
  assert.doesNotMatch(JSON.stringify(state.created), /Redis|PostgreSQL|redis|Cart|shopping/);
});

test('a site without the link type still gets the follow-up ticket', async () => {
  const { service, changeId } = await migrating({ failLink: true });
  assert.deepEqual(await service.followUp({ changeId, issueKey: 'OB-2' }), { key: 'OB-91' });
});

test('no follow-up ticket for someone who cannot see the issue or the decision', async () => {
  for (const lock of ['hidden', 'pageHidden']) {
    const { service, state, changeId } = await migrating();
    state[lock] = true;
    await assert.rejects(service.followUp({ changeId, issueKey: 'OB-2' }), /access/);
    assert.equal(state.created.length, 0);
  }
});

test('no follow-up ticket for work marked not affected', async () => {
  const { service, state, changeId } = await migrating();
  await service.decide({ changeId, issueKey: 'OB-2', verdict: 'dismissed' });
  await assert.rejects(service.followUp({ changeId, issueKey: 'OB-2' }), /not affected/);
  assert.equal(state.created.length, 0);
});

test('the follow-up is still linked from the ticket after the decision is reworded', async () => {
  const { service, changeId, edit } = await migrating();
  await service.followUp({ changeId, issueKey: 'OB-2' });
  await edit('Store all shopping carts in PostgreSQL from March');
  const [seen] = await service.listForViewer();
  assert.equal(seen.impacts[0].followUp, 'OB-91');
});

/** A Jira with three tickets, and nothing that can be written to. */
function thinking() {
  const queries = [];
  const found = [
    { key: 'PAY-1', fields: { summary: 'Build gRPC endpoints for the payments API' } },
    {
      key: 'PAY-2',
      fields: { summary: 'Send refund status to merchants', status: { statusCategory: { key: 'done' } } },
      properties: {
        'ripple-code': {
          stage: 'live', environment: 'Production', uses: ['grpc'],
          touches: [{ name: 'payments-api', uses: ['grpc'], about: ['payments', 'api'], calls: [], files: ['status.js'], words: [] }],
        },
      },
    },
    { key: 'PAY-3', fields: { summary: 'Plan the team offsite agenda' } },
  ];
  const api = {
    userSearchIssues: async (jql) => {
      queries.push(jql);
      return found;
    },
  };
  return { service: createService({ api, store: {}, log: () => {} }), queries };
}

test('a decision can be tried out to see which tickets changing it would reach', async () => {
  const { service } = thinking();
  const result = await service.preview({ before: 'Use gRPC for the payments API', after: 'Use GraphQL for the payments API' });
  assert.equal(result.changed, true);
  assert.deepEqual(result.impacts.map((i) => [i.key, i.decision.action]).sort(), [['PAY-1', 'Read the ticket'], ['PAY-2', 'Plan a migration']]);
});

test('a ticket that two searches find is listed once', async () => {
  const { service, queries } = thinking();
  const result = await service.preview({ before: 'Use gRPC for the payments API', after: 'Use GraphQL for the payments API' });
  assert.ok(queries.length > 1);
  assert.equal(result.impacts.length, 2);
});

test('a rewording that decides the same thing would break nothing', async () => {
  const { service, queries } = thinking();
  assert.deepEqual(await service.preview({ before: 'Use gRPC for the payments API', after: 'use gRPC for the payments API.' }), { changed: false, impacts: [] });
  assert.equal(queries.length, 0);
});

test('dropping a decision altogether can be tried out too', async () => {
  const { service } = thinking();
  const result = await service.preview({ before: 'Use gRPC for the payments API', after: '' });
  assert.equal(result.changed, true);
});

test('a preview needs a decision to start from, of a sensible length', async () => {
  const { service } = thinking();
  await assert.rejects(service.preview({ before: '   ', after: 'Use GraphQL' }), /decision as it is today/);
  await assert.rejects(service.preview({ before: undefined, after: 'Use GraphQL' }), /decision as it is today/);
  await assert.rejects(service.preview({ before: 'x'.repeat(2001), after: 'y' }), /too long/);
});

const SHA = 'c'.repeat(40);
const where = {
  source: { host: 'bitbucket', repo: 'acme/shop' },
  spots: [{ path: 'src/cart.go', from: 2, to: 3, commit: SHA }],
};
const goFile = ['package cart', 'var store = "redis"', 'var ttl = 30', 'func main() {}'].join('\n');

test('the lines behind a flag are read from the repository the pipeline named, as the viewer', async () => {
  const urls = [];
  const { service, changeId } = await migrating({ located: where, load: async (url) => (urls.push(url), goFile) });
  const { snippets } = await service.codeFor({ changeId, issueKey: 'OB-2' });
  assert.deepEqual(urls, [`https://api.bitbucket.org/2.0/repositories/acme/shop/src/${SHA}/src/cart.go`]);
  assert.equal(snippets[0].path, 'src/cart.go');
  assert.deepEqual(snippets[0].lines.filter((l) => l.match).map((l) => l.n), [2]);
});

test('someone who cannot see the ticket gets no lines', async () => {
  const { service, state, changeId } = await migrating({ located: where, load: async () => goFile });
  state.hidden = true;
  await assert.rejects(service.codeFor({ changeId, issueKey: 'OB-2' }), /access/);
});

test('a ticket with no line data gets no snippets and nothing is fetched', async () => {
  let fetched = false;
  const { service, changeId } = await migrating({ load: async () => ((fetched = true), goFile) });
  assert.deepEqual(await service.codeFor({ changeId, issueKey: 'OB-2' }), { snippets: [] });
  assert.equal(fetched, false);
});

test('a malformed request reads nothing', async () => {
  const { service, changeId } = await migrating({ located: where, load: async () => goFile });
  await assert.rejects(service.codeFor({ changeId, issueKey: '../x' }), /Unknown issue/);
  await assert.rejects(service.codeFor({ changeId: 'nope', issueKey: 'OB-2' }), /changed again/);
});

test('when GitHub cannot be reached the sample still shows its bundled lines, labelled', async () => {
  const { SAMPLE_SOURCE, SAMPLE_COMMIT } = await import('../src/sample-code.js');
  const sampleWhere = {
    source: SAMPLE_SOURCE,
    spots: [{ path: 'config/site_settings.yml', from: 2710, to: 2710, commit: SAMPLE_COMMIT }],
  };
  const { service, changeId } = await migrating({ located: sampleWhere, load: async () => { throw new Error('HTTP 503'); } });
  const { snippets } = await service.codeFor({ changeId, issueKey: 'OB-2' });
  assert.equal(snippets[0].bundled, true);
  assert.ok(snippets[0].lines.some((l) => l.n === 2710 && l.text.includes('us-east-1')));
});

test('another repository that cannot be reached is reported as unavailable, never as sample code', async () => {
  const { service, changeId } = await migrating({ located: where, load: async () => { throw new Error('HTTP 404'); } });
  const { snippets } = await service.codeFor({ changeId, issueKey: 'OB-2' });
  assert.equal(snippets[0].unavailable, true);
  assert.equal(snippets[0].bundled, undefined);
});

test('the bundled sample lines are used only for the sample repository on its own host', async () => {
  const { SAMPLE_SOURCE, SAMPLE_COMMIT } = await import('../src/sample-code.js');
  const spots = [{ path: 'config/site_settings.yml', from: 2710, to: 2710, commit: SAMPLE_COMMIT }];
  const other = SAMPLE_SOURCE.host === 'github' ? 'bitbucket' : 'github';
  const { service, changeId } = await migrating({ located: { source: { ...SAMPLE_SOURCE, host: other }, spots }, load: async () => { throw new Error('HTTP 404'); } });
  const { snippets } = await service.codeFor({ changeId, issueKey: 'OB-2' });
  assert.equal(snippets[0].unavailable, true);
  assert.equal(snippets[0].bundled, undefined);
});

const said = (text) => ({ choices: [{ message: { content: text } }] });

test('the explanation is asked for as the viewer, from the lines and the decision, and shown as plain text', async () => {
  const asked = [];
  const { service, changeId } = await migrating({
    located: where,
    load: async () => goFile,
    explain: async (prompt) => (asked.push(prompt), said('The cart is kept in [Redis](https://x.example) by default.')),
  });
  const result = await service.explainCode({ changeId, issueKey: 'OB-2' });
  assert.deepEqual(result, { answer: 'The cart is kept in Redis by default.' });
  assert.equal(asked.length, 1);
  assert.match(asked[0].user, /Store shopping carts in Redis/);
  assert.match(asked[0].user, /Store shopping carts in PostgreSQL/);
  assert.match(asked[0].user, /2 \| var store = "redis"/);
});

test('a model that fails, runs out of quota or answers nothing never breaks the page', async () => {
  for (const explain of [async () => { throw new Error('429 FORGE_LLMS_USAGE_QUOTA_EXCEEDED'); }, async () => said('   ')]) {
    const { service, changeId } = await migrating({ located: where, load: async () => goFile, explain });
    assert.deepEqual(await service.explainCode({ changeId, issueKey: 'OB-2' }), { unavailable: true });
  }
});

test('with no model wired in, or no lines to read, the model is never called', async () => {
  let calls = 0;
  const explain = async () => (calls++, said('x'));
  const off = await migrating({ located: where, load: async () => goFile });
  assert.deepEqual(await off.service.explainCode({ changeId: off.changeId, issueKey: 'OB-2' }), { unavailable: true });
  const noLines = await migrating({ explain });
  assert.deepEqual(await noLines.service.explainCode({ changeId: noLines.changeId, issueKey: 'OB-2' }), { unavailable: true });
  const unreadable = await migrating({ located: where, load: async () => { throw new Error('HTTP 404'); }, explain });
  assert.deepEqual(await unreadable.service.explainCode({ changeId: unreadable.changeId, issueKey: 'OB-2' }), { unavailable: true });
  assert.equal(calls, 0);
});

test('someone who cannot see the ticket gets no explanation, and the model is not called', async () => {
  let calls = 0;
  const { service, state, changeId } = await migrating({ located: where, load: async () => goFile, explain: async () => (calls++, said('x')) });
  state.hidden = true;
  await assert.rejects(service.explainCode({ changeId, issueKey: 'OB-2' }), /access/);
  await assert.rejects(service.explainCode({ changeId, issueKey: '../x' }), /Unknown issue/);
  assert.equal(calls, 0);
});

test('an answer the model ran out of room for is never shown half finished', async () => {
  const cut = { choices: [{ finish_reason: 'max_tokens', message: { content: 'The s3_region setting defaults to "us-east' } }] };
  const { service, changeId } = await migrating({ located: where, load: async () => goFile, explain: async () => cut });
  assert.deepEqual(await service.explainCode({ changeId, issueKey: 'OB-2' }), { unavailable: true });
});

test('the agent gets the decision, the chain and the numbered lines for a ticket, as the viewer', async () => {
  const { service } = await migrating({ located: where, load: async () => goFile });
  const result = await service.codeForIssue({ issueKey: 'OB-2' });
  assert.equal(result.issueKey, 'OB-2');
  assert.equal(result.changes.length, 1);
  const [change] = result.changes;
  assert.match(change.before, /Redis/);
  assert.match(change.after, /PostgreSQL/);
  assert.ok(change.chain.includes('->'));
  assert.ok(change.files.length >= 1);
  const [file] = change.files;
  assert.ok(file.path && file.url);
  assert.ok(file.lines.some((line) => /^2 \| var store = "redis"/.test(line)));
});

test('a ticket with no readable lines still answers, with a reason and no lines', async () => {
  const none = await migrating();
  const empty = await none.service.codeForIssue({ issueKey: 'OB-2' });
  assert.deepEqual(empty.changes.flatMap((c) => c.files), []);
  assert.match(empty.note, /no code lines/i);
  const down = await migrating({ located: where, load: async () => { throw new Error('HTTP 404'); } });
  const result = await down.service.codeForIssue({ issueKey: 'OB-2' });
  assert.deepEqual(result.changes.flatMap((c) => c.files), []);
});

test('the agent cannot read code for a ticket the viewer cannot see, or a malformed key', async () => {
  let loads = 0;
  const { service, state } = await migrating({ located: where, load: async () => (loads++, goFile) });
  await assert.rejects(service.codeForIssue({ issueKey: '../x' }), /Unknown issue/);
  state.hidden = true;
  const hidden = await service.codeForIssue({ issueKey: 'OB-2' });
  assert.deepEqual(hidden.changes, []);
  assert.equal(loads, 0);
});

test('what the agent is handed is bounded', async () => {
  const long = { ...goFile };
  const { service } = await migrating({ located: where, load: async () => Array.from({ length: 400 }, (_, i) => `line ${i + 1} us-east-1 ${'x'.repeat(400)}`).join('\n') });
  const result = await service.codeForIssue({ issueKey: 'OB-2' });
  for (const change of result.changes) {
    assert.ok(change.files.length <= 3);
    for (const file of change.files) {
      assert.ok(file.lines.length <= 30);
      assert.ok(file.lines.every((line) => line.length <= 260));
    }
  }
  void long;
});
