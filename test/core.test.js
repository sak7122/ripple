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
