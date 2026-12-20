import { test } from 'node:test';
import assert from 'node:assert/strict';
import { byReview, countsOf, heroHeight, heroOf, progressOf, verdictOf, wordDiff } from '../src/core/view.js';

const impact = (key, { status = 'open', stage, kind = 'direct', environment = '', action = 'Read the ticket' } = {}) => ({
  key,
  status,
  summary: `Summary of ${key}`,
  decision: { action },
  code: stage ? { kind, stage, environment, path: ['cart', 'redis'], tech: 'redis' } : null,
});
const change = (...impacts) => ({ impacts });

test('counts each flagged ticket once, however many changes flag it', () => {
  const counts = countsOf([change(impact('A-1'), impact('A-2')), change(impact('A-1'))]);
  assert.equal(counts.flagged, 2);
});

test('does not count a ticket that was marked not affected', () => {
  const counts = countsOf([change(impact('A-1', { status: 'dismissed', stage: 'live' }))]);
  assert.deepEqual(counts, { flagged: 0, live: 0, unmerged: 0, review: 0 });
});

test('counts tickets in production and tickets whose code is not merged', () => {
  const counts = countsOf([change(
    impact('A-1', { stage: 'live' }),
    impact('A-2', { stage: 'review' }),
    impact('A-3', { stage: 'review' }),
    impact('A-4', { stage: 'merged' }),
  )]);
  assert.equal(counts.live, 1);
  assert.equal(counts.unmerged, 2);
});

test('a ticket is counted at the furthest stage any change knows of', () => {
  const counts = countsOf([change(impact('A-1', { stage: 'review' })), change(impact('A-1', { stage: 'live' }))]);
  assert.equal(counts.live, 1);
  assert.equal(counts.unmerged, 0);
});

test('a ticket waits for review while any of its flags is open', () => {
  const counts = countsOf([
    change(impact('A-1', { status: 'confirmed' }), impact('A-2', { status: 'confirmed' })),
    change(impact('A-1')),
  ]);
  assert.equal(counts.review, 1);
});

test('counts nothing before the list has loaded', () => {
  assert.deepEqual(countsOf(null), { flagged: 0, live: 0, unmerged: 0, review: 0 });
});

test('groups impacts by what a person has said about them, keeping their order', () => {
  const groups = byReview([
    impact('A-1'), impact('A-2', { status: 'dismissed' }), impact('A-3', { status: 'confirmed' }), impact('A-4'),
  ]);
  assert.deepEqual(groups.open.map((i) => i.key), ['A-1', 'A-4']);
  assert.deepEqual(groups.confirmed.map((i) => i.key), ['A-3']);
  assert.deepEqual(groups.dismissed.map((i) => i.key), ['A-2']);
});

test('marks only the words that changed', () => {
  assert.deepEqual(wordDiff('Store carts in Redis for now', 'Store carts in PostgreSQL for now'), {
    before: [{ text: 'Store carts in', changed: false }, { text: 'Redis', changed: true }, { text: 'for now', changed: false }],
    after: [{ text: 'Store carts in', changed: false }, { text: 'PostgreSQL', changed: true }, { text: 'for now', changed: false }],
  });
});

test('an added clause is marked on the new side only', () => {
  assert.deepEqual(wordDiff('Use gRPC', 'Use gRPC between services'), {
    before: [{ text: 'Use gRPC', changed: false }],
    after: [{ text: 'Use gRPC', changed: false }, { text: 'between services', changed: true }],
  });
});

test('a removed decision is changed from end to end', () => {
  assert.deepEqual(wordDiff('Use REST', ''), { before: [{ text: 'Use REST', changed: true }], after: [] });
});

test('very long decisions are shown whole instead of compared word by word', () => {
  const long = Array.from({ length: 500 }, (_, i) => `w${i}`).join(' ');
  assert.deepEqual(wordDiff(long, `${long} more`), {
    before: [{ text: long, changed: false }],
    after: [{ text: `${long} more`, changed: false }],
  });
});

test('the hero places each ticket on the ring for how far its code got', () => {
  const { pins } = heroOf([change(
    impact('A-1'),
    impact('A-2', { stage: 'review' }),
    impact('A-3', { stage: 'merged' }),
    impact('A-4', { stage: 'deployed' }),
    impact('A-5', { stage: 'live' }),
  )]);
  assert.deepEqual(Object.fromEntries(pins.map((p) => [p.key, p.ring])), { 'A-1': 0, 'A-2': 1, 'A-3': 2, 'A-4': 3, 'A-5': 4 });
});

test('the hero shows a ticket once, at its furthest ring, with that change\'s action', () => {
  const { pins } = heroOf([
    change(impact('A-1', { stage: 'review', action: 'Hold the merge' })),
    change(impact('A-1', { stage: 'live', action: 'Plan a migration' })),
  ]);
  assert.deepEqual(pins, [{ key: 'A-1', ring: 4, action: 'Plan a migration' }]);
});

test('the hero leaves out tickets marked not affected', () => {
  const { pins } = heroOf([change(impact('A-1', { status: 'dismissed' }))]);
  assert.deepEqual(pins, []);
});

test('the hero labels the tickets that got furthest and counts the rest', () => {
  const near = Array.from({ length: 9 }, (_, i) => impact(`N-${i + 1}`));
  const hero = heroOf([change(...near, impact('L-1', { stage: 'live' }))]);
  assert.equal(hero.pins.length, 8);
  assert.equal(hero.pins[0].key, 'L-1');
  assert.equal(hero.more, 2);
});

test('the hero is given ticket keys and actions, and no decision or ticket text', () => {
  const hero = heroOf([{ before: 'secret old', after: 'secret new', pageTitle: 'secret page', impacts: [impact('A-1')] }]);
  assert.doesNotMatch(JSON.stringify(hero), /secret|Summary of/);
});

test('the verdict on a flagged ticket is what to do about it', () => {
  const open = { ...impact('A-1', { stage: 'review', action: 'Hold the merge' }) };
  open.decision.why = 'Not merged yet.';
  assert.deepEqual(verdictOf(open), { tone: 'warning', heading: 'Hold the merge', text: 'Not merged yet.' });
});

test('the verdict is louder once the code is deployed, and calm with no code', () => {
  assert.equal(verdictOf(impact('A-1', { stage: 'live' })).tone, 'danger');
  assert.equal(verdictOf(impact('A-1', { stage: 'deployed' })).tone, 'danger');
  assert.equal(verdictOf(impact('A-1')).tone, 'information');
});

test('a ticket marked not affected is no longer told what to do', () => {
  const verdict = verdictOf(impact('A-1', { status: 'dismissed', stage: 'review', action: 'Hold the merge' }));
  assert.deepEqual(verdict, { tone: 'neutral', heading: 'Not affected', text: 'This ticket was reviewed. Nothing to do.' });
});

test('a resolved ticket is no longer counted or drawn in the hero', () => {
  const changes = [change(impact('A-1', { status: 'resolved', stage: 'live' }))];
  assert.deepEqual(countsOf(changes), { flagged: 0, live: 0, unmerged: 0, review: 0 });
  assert.deepEqual(heroOf(changes).pins, []);
});

test('resolved tickets have their own group', () => {
  assert.deepEqual(byReview([impact('A-1', { status: 'resolved' })]).resolved.map((i) => i.key), ['A-1']);
});

test('progress counts tickets that were resolved or ruled out', () => {
  const impacts = ['open', 'confirmed', 'resolved', 'dismissed', 'open'].map((status, i) => impact(`A-${i}`, { status }));
  assert.deepEqual(progressOf(impacts), { handled: 2, total: 5 });
});

test('a resolved ticket is no longer told what to do', () => {
  assert.deepEqual(verdictOf(impact('A-1', { status: 'resolved', stage: 'live' })), {
    tone: 'success', heading: 'Resolved', text: 'This ticket has been dealt with.',
  });
});

test('the hero takes most of a laptop screen and leaves the sample below the fold', () => {
  assert.equal(heroHeight(1040), 750);
  assert.equal(heroHeight(880), 590);
});

test('the hero stays usable on a short screen and does not tower on a tall one', () => {
  assert.equal(heroHeight(600), 520);
  assert.equal(heroHeight(2100), 1000);
});

test('the hero has a height even when the screen size is unknown', () => {
  for (const unknown of [undefined, 0, NaN]) assert.equal(heroHeight(unknown), 680);
});
