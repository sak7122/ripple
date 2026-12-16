import test from 'node:test';
import assert from 'node:assert/strict';
import { commentDoc } from '../src/core/comment.js';
import { decide } from '../src/core/verdict.js';

const change = {
  pageId: '360449',
  pageTitle: 'Acquisition of Initech',
  pageUrl: 'https://team.atlassian.net/wiki/spaces/BOARD/pages/360449/Acquisition+of+Initech',
  before: 'Keep Initech on REST until the sale closes',
  after: 'Move Initech to gRPC before the layoffs',
  decision: { action: 'Read the ticket', why: 'Only the wording matches.' },
};
const href = (doc) => doc.content.flatMap((p) => p.content).find((n) => n.marks)?.marks[0].attrs.href;

test('by default nothing from the Confluence page is copied into Jira', () => {
  const body = JSON.stringify(commentDoc(change));
  assert.doesNotMatch(body, /Initech|Acquisition|layoffs|BOARD/);
  assert.match(body, /Read the ticket/);
});

test('the link names the page by ID, because a normal page link has the title in it', () => {
  assert.equal(href(commentDoc(change)), 'https://team.atlassian.net/wiki/pages/viewpage.action?pageId=360449');
});

test('the title and both wordings are included when the person asks for them', () => {
  const body = JSON.stringify(commentDoc(change, { includeWording: true }));
  assert.match(body, /Acquisition of Initech/);
  assert.match(body, /Before: Keep Initech on REST until the sale closes/);
  assert.match(body, /Now: Move Initech to gRPC before the layoffs/);
});

test('a removed decision says so', () => {
  const body = JSON.stringify(commentDoc({ ...change, after: '' }, { includeWording: true }));
  assert.match(body, /The decision was removed from the page/);
});

test('a page address that cannot be read gives a comment without a link', () => {
  assert.equal(href(commentDoc({ ...change, pageUrl: '' })), undefined);
});

test('the route through the code is left out too, because it ends in a word from the decision', () => {
  const held = { ...change, decision: decide({ kind: 'direct', path: ['payments-api', 'initech-ledger'] }, 'review') };
  const plain = JSON.stringify(commentDoc(held));
  assert.doesNotMatch(plain, /initech/i);
  assert.match(plain, /What to do: Hold the merge\. This builds on the old decision and is not merged yet\./);
  assert.match(JSON.stringify(commentDoc(held, { includeWording: true })), /payments-api → initech-ledger/);
});
