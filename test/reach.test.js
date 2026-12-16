import test from 'node:test';
import assert from 'node:assert/strict';
import { howFar, pullsFromJira } from '../src/core/reach.js';

const pr = (status) => ({ title: 'PR', status, url: null });
const deploy = (state, environment, production = false) => ({ name: '#1', state, environment, production, url: null });
const found = (pulls = [], deployments = [], incomplete = []) => ({ pulls, deployments, incomplete });

test('nothing linked means there is no code to undo', () => {
  assert.equal(howFar(found()).stage, 'none');
});

test('a declined pull request is not code anyone has to undo', () => {
  assert.equal(howFar(found([pr('declined')])).stage, 'none');
});

test('an open or draft pull request can still be stopped', () => {
  assert.equal(howFar(found([pr('open')])).stage, 'review');
  assert.equal(howFar(found([pr('draft')])).stage, 'review');
  assert.match(howFar(found([pr('open')])).advice, /Hold the merge/);
});

test('one merged pull request outranks any that are still open', () => {
  assert.equal(howFar(found([pr('open'), pr('merged')])).stage, 'merged');
});

test('a successful deployment outside production is named after its environment', () => {
  const reach = howFar(found([pr('merged')], [deploy('successful', 'Staging')]));
  assert.equal(reach.stage, 'deployed');
  assert.equal(reach.label, 'Deployed to Staging');
});

test('a successful production deployment outranks everything else', () => {
  const reach = howFar(found([pr('open')], [deploy('successful', 'Staging'), deploy('successful', 'Production', true)]));
  assert.equal(reach.stage, 'live');
});

test('a deployment that failed, was rolled back or has not finished did not get there', () => {
  for (const state of ['failed', 'rolled_back', 'cancelled', 'pending', 'in_progress']) {
    assert.equal(howFar(found([pr('merged')], [deploy(state, 'Production', true)])).stage, 'merged', state);
  }
});

test('finding nothing is not the same as there being nothing', () => {
  assert.equal(howFar(found([], [], ['pull requests'])).stage, 'unknown');
  assert.equal(howFar(found([], [], ['deployments'])).stage, 'unknown');
});

test('a failure in an unrelated source does not make the answer unknown', () => {
  assert.equal(howFar(found([], [], ['goals', 'people'])).stage, 'none');
});

test('says so when the code may have gone further than could be checked', () => {
  const reach = howFar(found([pr('merged')], [], ['deployments']));
  assert.equal(reach.stage, 'merged');
  assert.match(reach.advice, /Could not check deployments/);
});

test('production is certain even when pull requests could not be read', () => {
  const reach = howFar(found([], [deploy('successful', 'Production', true)], ['pull requests']));
  assert.equal(reach.stage, 'live');
  assert.doesNotMatch(reach.advice, /Could not check/);
});

test('a closed pull request of unknown outcome is not reported as merged or as no code', () => {
  const reach = howFar(found([pr('closed')]));
  assert.equal(reach.stage, 'closed');
  assert.match(reach.advice, /Check whether it was merged/);
});

test('an open pull request outranks a closed one', () => {
  assert.equal(howFar(found([pr('closed'), pr('open')])).stage, 'review');
});

// What Jira's development JQL answers for an issue, keyed by the clause asked.
const jira = (all, open, asked = []) => async (clause) => {
  asked.push(clause);
  return clause.includes('.open') ? open : all;
};

test('Jira saying an issue has no pull requests gives none, in one question', async () => {
  const asked = [];
  assert.deepEqual(await pullsFromJira(jira(false, false, asked)), []);
  assert.deepEqual(asked, ['development[pullrequests].all > 0']);
});

test('Jira saying an issue has an open pull request gives an open one', async () => {
  assert.deepEqual(await pullsFromJira(jira(true, true)), [{ title: 'Open pull request', status: 'open', url: null }]);
});

test('Jira saying an issue has pull requests but none open gives a closed one', async () => {
  assert.deepEqual(await pullsFromJira(jira(true, false)), [{ title: 'Closed pull request', status: 'closed', url: null }]);
});

test('Jira failing to answer is not read as no pull requests', async () => {
  await assert.rejects(pullsFromJira(async () => { throw new Error('400'); }), /400/);
});

test('code a pipeline reported as live is live, even before Jira has heard of it', async () => {
  const { withReported } = await import('../src/core/reach.js');
  const none = howFar({ pulls: [], deployments: [], incomplete: [] });
  assert.equal(withReported(none, { stage: 'live', environment: 'Production' }).label, 'Live in production');
  assert.equal(withReported(none, { stage: 'deployed', environment: 'Staging' }).label, 'Deployed to Staging');
  assert.equal(withReported(none, { stage: 'merged' }).stage, 'merged');
  assert.equal(withReported(none, { stage: 'review' }).label, 'Code not merged yet');
});

test('what Jira knows wins when it has gone further than the last report', async () => {
  const { withReported } = await import('../src/core/reach.js');
  const live = howFar({ pulls: [], deployments: [{ state: 'successful', production: true }], incomplete: [] });
  assert.deepEqual(withReported(live, { stage: 'review' }), live);
  const open = howFar({ pulls: [{ status: 'open' }], deployments: [], incomplete: [] });
  assert.deepEqual(withReported(open, { stage: 'review' }), open);
});

test('a report answers when Jira could not', async () => {
  const { withReported } = await import('../src/core/reach.js');
  const unknown = howFar({ pulls: [], deployments: [], incomplete: ['pull requests'] });
  assert.equal(withReported(unknown, { stage: 'review' }).stage, 'review');
  assert.deepEqual(withReported(unknown, null), unknown);
});
