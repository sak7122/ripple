import test from 'node:test';
import assert from 'node:assert/strict';
import { diffDecisions, extractDecisions } from '../src/core/decisions.js';
import { candidateQueries, scoreIssue } from '../src/core/matcher.js';

const text = (value) => ({ type: 'text', text: value });
const doc = (...decisions) => ({
  type: 'doc',
  content: [
    {
      type: 'decisionList',
      content: decisions.map(([id, value]) => ({ type: 'decisionItem', attrs: { localId: id }, content: [text(value)] })),
    },
  ],
});
const issue = (key, summary, description = '', extra = {}) => ({
  key,
  fields: {
    summary,
    description: description && { type: 'doc', content: [{ type: 'paragraph', content: [text(description)] }] },
    status: { name: 'To Do' },
    ...extra,
  },
});
const change = { kind: 'changed', before: 'Use REST for the payments API', after: 'Use gRPC for the payments API' };

test('extracts native decision items, including nested ones', () => {
  const nested = { type: 'doc', content: [{ type: 'layoutSection', content: doc(['a', 'Ship weekly']).content }] };
  assert.deepEqual(extractDecisions(nested), [{ id: 'a', text: 'Ship weekly' }]);
  assert.deepEqual(extractDecisions({}), []);
});

test('reports changed and removed decisions, not added ones', () => {
  const before = extractDecisions(doc(['a', 'Use REST'], ['b', 'Ship weekly']));
  const after = extractDecisions(doc(['a', 'Use gRPC'], ['c', 'Hire two']));
  assert.deepEqual(diffDecisions(before, after).map((c) => [c.id, c.kind]), [['a', 'changed'], ['b', 'removed']]);
});

test('ignores cosmetic edits but catches a negation', () => {
  const diff = (a, b) => diffDecisions([{ id: 'a', text: a }], [{ id: 'a', text: b }]);
  assert.equal(diff('Use REST for payments', 'use REST for the payment.').length, 0);
  assert.equal(diff('We will support IE11', 'We will not support IE11').length, 1);
});

test('flags work that still uses the old wording, with evidence', () => {
  const found = scoreIssue(change, issue('PAY-1', 'Add REST endpoint for payments API'), '99');
  assert.equal(found.level, 'likely');
  assert.match(found.evidence[0], /Still says "rest"/);
});

test('does not flag unrelated work sharing one word', () => {
  assert.equal(scoreIssue(change, issue('OPS-1', 'Rest day rota for support'), '99'), null);
  assert.equal(scoreIssue(change, issue('WEB-1', 'Payments page colours'), '99'), null);
});

test('lowers the score when the new wording is already there', () => {
  const stale = scoreIssue(change, issue('PAY-1', 'REST payments API client'), '99');
  const migrating = scoreIssue(change, issue('PAY-2', 'Move REST payments API client to gRPC'), '99');
  assert.ok(migrating.score < stale.score);
});

test('flags work linked to the decision page, and only that page', () => {
  const linking = (id) => issue('PAY-3', 'Follow the design', '', {
    description: { type: 'doc', content: [{ type: 'inlineCard', attrs: { url: `https://x.atlassian.net/wiki/spaces/A/pages/${id}/Design` } }] },
  });
  assert.equal(scoreIssue(change, linking(99), '99').level, 'likely');
  assert.equal(scoreIssue(change, linking(999), '99'), null);
});

test('builds a candidate query over open issues without injectable text', () => {
  const jql = candidateQueries({ before: 'Use "node.js" OR project = X', after: 'Use Go' }).open;
  assert.match(jql, /^statusCategory != Done AND \(/);
  for (const term of jql.match(/text ~ "[^"]*"/g)) assert.match(term, /^text ~ "[a-z0-9 ]+"$/);
  assert.equal(candidateQueries({ before: 'to the', after: '' }), null);
});

const diffOf = (before, after) => diffDecisions([{ id: 'a', text: before }], [{ id: 'a', text: after }]);
const flags = (before, after, summary) => scoreIssue(diffOf(before, after)[0], issue('X-1', summary), '99') !== null;

test('a changed number is a changed decision, even a single digit', () => {
  assert.equal(diffOf('Retry failed payments 3 times', 'Retry failed payments 5 times').length, 1);
  assert.equal(diffOf('Keep audit logs for 1 year', 'Keep audit logs for 7 years').length, 1);
  assert.ok(flags('Retry failed payments 3 times', 'Retry failed payments 5 times', 'Retry failed payments 3 times in the worker'));
});

test('the English word "rest" is not the REST in a decision', () => {
  const [before, after] = ['Use REST for the payments API', 'Use gRPC for the payments API'];
  assert.ok(!flags(before, after, 'Finish the rest of the payments API docs'));
  assert.ok(!flags(before, after, 'Fix payments API typo and do the rest later'));
  assert.ok(flags(before, after, 'Build REST endpoints for the payments API'));
  assert.ok(flags(before, after, 'Add a rest api for payments'));
});

test('a decision that writes rest as an ordinary word still matches it', () => {
  assert.ok(flags('Give support a rest day every week', 'Give support a free afternoon every week', 'Plan the support rest day'));
});

test('ruling something out drops it, although the word is still on the page', () => {
  assert.ok(flags('Use Redis for carts', 'Do not use Redis for carts', 'Cache carts in Redis'));
  assert.ok(flags('Use Redis for carts', 'Use Postgres for carts, not Redis', 'Cache carts in Redis'));
  assert.ok(flags('Use Redis for carts', 'Use Postgres instead of Redis for carts', 'Cache carts in Redis'));
  assert.ok(flags('Use Redis for carts', 'Don’t use Redis for carts', 'Cache carts in Redis'));
  assert.ok(flags('Use Redis for carts', 'Never store carts in Redis', 'Cache carts in Redis'));
});

test('something that was already ruled out is not dropped a second time', () => {
  assert.ok(!flags('Use Postgres for carts, not Redis', 'Use Postgres 16 for carts, not Redis', 'Cache carts in Redis'));
});

test('ruling something out does not flag work that never mentions it', () => {
  assert.ok(!flags('Use Redis for carts', 'Do not use Redis for carts', 'Restyle the carts page'));
});
