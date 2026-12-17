import test from 'node:test';
import assert from 'node:assert/strict';
import { worthChecking } from '../src/core/events.js';

const updated = (...fields) => ({
  eventType: 'avi:jira:updated:issue',
  changelog: { items: fields.map((field) => ({ field })) },
});

test('a new issue is worth checking', () => {
  assert.equal(worthChecking({ eventType: 'avi:jira:created:issue' }), true);
});

test('an edit to the words of an issue is worth checking', () => {
  for (const field of ['summary', 'description', 'labels']) assert.equal(worthChecking(updated(field)), true);
});

test('an edit that leaves the words alone is not', () => {
  assert.equal(worthChecking(updated('assignee', 'status', 'priority')), false);
});

test('an edit that does not say what changed is checked', () => {
  assert.equal(worthChecking({ eventType: 'avi:jira:updated:issue' }), true);
});
