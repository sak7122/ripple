import test from 'node:test';
import assert from 'node:assert/strict';
import { createService } from '../src/service.js';
import { diffDecisions, onlyAdds } from '../src/core/decisions.js';

const doc = (value) => ({
  type: 'doc',
  content: [{ type: 'decisionList', content: [{ type: 'decisionItem', attrs: { localId: 'd1' }, content: [{ type: 'text', text: value }] }] }],
});
const adf = (value) => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: value }] }] });

/** One decision page and a Jira whose issues can be read, searched and closed. */
function world(before, after, tickets, { search } = {}) {
  const texts = { 1: before, 2: after };
  const state = { current: 2, pageHidden: false };
  const issues = new Map(Object.entries(tickets).map(([key, t]) => [key, { done: false, description: '', ...t }]));
  const properties = new Map();
  const raw = (key) => {
    const { summary, description, done } = issues.get(key);
    return {
      key,
      fields: {
        summary,
        description: adf(description),
        created: '2026-12-18T10:00:00.000Z',
        project: { key: 'PAY' },
        status: { statusCategory: { key: done ? 'done' : 'new' } },
      },
      properties: {},
    };
  };
  const seen = (key) => ({
    id: '1', key, summary: issues.get(key).summary, issueStatus: '', done: issues.get(key).done,
    description: adf(issues.get(key).description), labels: [],
    entries: structuredClone(properties.get(key) ?? []),
  });
  const write = async (key, entries) => properties.set(key, structuredClone(entries));
  const page = (v = state.current) => ({ title: 'Decisions', status: 'current', version: v, url: 'https://x/wiki/pages/99', doc: doc(texts[v]) });
  const api = {
    getPage: async (id, version) => page(version),
    userPage: async (id, version) => (state.pageHidden ? null : page(version)),
    searchIssues: async (jql) => {
      if (jql.includes('rippleUses') || jql.includes('development')) return [];
      const open = [...issues.keys()].filter((key) => !issues.get(key).done);
      return (search ? search(jql, open) : open).map(raw);
    },
    taggedIssues: async () => [...properties].filter(([, e]) => e.length).map(([key]) => key),
    flaggedEntries: async () => structuredClone([...properties.values()].flat()),
    appIssue: async (key) => ({ ...raw(key), properties: { ripple: { entries: structuredClone(properties.get(key) ?? []) } } }),
    readImpacts: async (key) => structuredClone(properties.get(key) ?? []),
    writeImpacts: write,
    userWriteImpacts: write,
    userIssue: async (key) => seen(key),
    userImpactedIssues: async () => [...properties.keys()].map(seen),
    addComment: async () => '1',
  };
  const snapshots = new Map();
  const impacted = new Map();
  const store = {
    getSnapshot: async (id) => snapshots.get(id),
    saveSnapshot: async (id, s) => snapshots.set(id, s),
    getImpacted: async (p, d) => impacted.get(`${p}:${d}`),
    saveImpacted: async (p, d, keys) => impacted.set(`${p}:${d}`, keys),
    getSample: async () => undefined,
  };
  const service = createService({ api, store, log: () => {} });
  const edit = async (text) => {
    state.current += 1;
    texts[state.current] = text;
    await service.analyzePage('99');
  };
  return { service, state, issues, properties, edit };
}

// 1. A decision page can be restricted. The issue property cannot.

test('nothing from a decision is saved on the ticket, where people without the page can read it', async () => {
  const w = world('Acquire Initech in March', 'Acquire Globex in March', {
    'PAY-1': { summary: 'Prepare the Initech acquisition in March' },
  });
  await w.service.analyzePage('99');
  assert.ok(w.properties.get('PAY-1')?.length, 'the ticket should be flagged');
  assert.doesNotMatch(JSON.stringify([...w.properties]), /initech|globex|march|acquire/i);
});

test('stuffing a new ticket with guesses does not get the new decision written onto it', async () => {
  const w = world('Acquire Initech in March', 'Acquire Globex in March', {
    'PAY-1': { summary: 'Prepare the Initech acquisition in March' },
  });
  await w.service.analyzePage('99');
  w.issues.set('PAY-2', { done: false, summary: 'Acquire Initech in March', description: 'umbrella hooli globex soylent' });
  await w.service.checkIssue('PAY-2');
  assert.doesNotMatch(JSON.stringify(w.properties.get('PAY-2') ?? []), /globex/i);
});

test('someone who can open the decision page still sees why a ticket was flagged', async () => {
  const w = world('Acquire Initech in March', 'Acquire Globex in March', {
    'PAY-1': { summary: 'Prepare the Initech acquisition in March' },
  });
  await w.service.analyzePage('99');
  const [change] = await w.service.listForViewer();
  assert.match(change.impacts[0].evidence.join('\n'), /Still says "initech"/);
});

// 2. Edits that reverse a decision using only small words.

const reversals = [
  ['Charge customers before sending the invoice', 'Charge customers after sending the invoice'],
  ['Refunds must be approved by finance', 'Refunds may be approved by finance'],
  ['Encrypt all nightly backups', 'Encrypt some nightly backups'],
  ['Admins export customer reports', 'Only admins export customer reports'],
  ['Migrate sessions from Redis to Postgres', 'Migrate sessions from Postgres to Redis'],
];
for (const [before, after] of reversals) {
  test(`is a change of decision: "${before}" -> "${after}"`, () => {
    assert.equal(diffDecisions([{ id: 'd1', text: before }], [{ id: 'd1', text: after }]).length, 1);
  });
}

const rewordings = [
  ['Use gRPC for the payments API', 'use gRPC for the payments API.'],
  ['Use gRPC for the payments API', 'For the payments API, use gRPC'],
  ['Use gRPC for the payments API', 'We should use gRPC for the payments API'],
  ['Charge customers before sending the invoice', 'Before sending the invoice, charge customers'],
  ['Move sessions from Redis to Postgres', 'Move sessions to Postgres from Redis'],
];
for (const [before, after] of rewordings) {
  test(`is only a rewording: "${before}" -> "${after}"`, () => {
    assert.deepEqual(diffDecisions([{ id: 'd1', text: before }], [{ id: 'd1', text: after }]), []);
  });
}

test('a verdict does not survive "before" turning into "after"', () => {
  assert.equal(onlyAdds('Charge customers before sending the invoice', 'Charge customers after sending the invoice'), false);
});

// 3. A large site, where common words match far more tickets than one search returns.

test('a ticket naming what was dropped is found even when newer tickets share the common words', async () => {
  const tickets = { 'PAY-1': { summary: 'Copy EU customer data to AWS Virginia' } };
  for (let i = 2; i <= 400; i++) tickets[`PAY-${i}`] = { summary: `Tidy the customer list, part ${i}` };
  const search = (jql, open) => {
    const keys = /"customer"/.test(jql) ? [...open].reverse() : open.filter((key) => key === 'PAY-1');
    return keys.slice(0, 300);
  };
  const w = world('Store EU customer data in AWS Virginia', 'Store EU customer data in AWS Frankfurt', tickets, { search });
  const [change] = await w.service.analyzePage('99');
  assert.ok(change.impacts.some((i) => i.key === 'PAY-1'));
});

// 4. Work that was dealt with stays on record.

async function handled(verdicts) {
  const w = world('Use REST for the payments API', 'Use gRPC for the payments API', {
    'PAY-1': { summary: 'REST payments API work' },
  });
  const [{ changeId }] = await w.service.analyzePage('99');
  for (const verdict of verdicts) await w.service.decide({ changeId, issueKey: 'PAY-1', verdict });
  return w;
}
const statuses = async (w) => (await w.service.listForViewer()).flatMap((c) => c.impacts.map((i) => i.status));

test('a confirmed ticket that was fixed and closed survives the decision gaining a word', async () => {
  const w = await handled(['confirmed']);
  w.issues.get('PAY-1').done = true;
  await w.edit('Use gRPC for the public payments API');
  assert.deepEqual(await statuses(w), ['resolved']);
});

test('a ticket rewritten for the new decision keeps its resolved mark when the decision gains a word', async () => {
  const w = await handled(['confirmed', 'resolved']);
  w.issues.get('PAY-1').summary = 'gRPC payments work';
  await w.edit('Use gRPC for the public payments API');
  assert.deepEqual(await statuses(w), ['resolved']);
});

test('a resolved ticket is cleared when the old decision is put back', async () => {
  const w = await handled(['confirmed', 'resolved']);
  await w.edit('Use REST for the payments API');
  assert.deepEqual(await statuses(w), []);
});

test('a ticket rewritten for the new decision is asked about again if that decision is reversed', async () => {
  const w = await handled(['confirmed', 'resolved']);
  w.issues.get('PAY-1').summary = 'gRPC payments work';
  await w.edit('Use REST for the payments API');
  assert.deepEqual(await statuses(w), ['open']);
});
