import test from 'node:test';
import assert from 'node:assert/strict';
import { codeLink, contextFromReport, mergeContext } from '../src/core/code.js';
import { decide } from '../src/core/verdict.js';
import { scoreIssue } from '../src/core/matcher.js';

const change = { kind: 'changed', before: 'Store shopping carts in Redis', after: 'Store shopping carts in PostgreSQL' };

const map = {
  components: {
    cartservice: { paths: ['src/cartservice/', 'terraform/memorystore'], uses: ['redis'], about: ['cart'] },
    checkoutservice: { paths: ['src/checkoutservice/'], calls: ['cartservice'] },
    imageservice: { paths: ['src/imageservice/'], uses: ['redis'], about: ['image'] },
  },
};

const report = (files, extra = {}) => ({
  repo: 'online-boutique',
  ref: 'some-branch',
  stage: 'review',
  map,
  files: files.map(([path, ...words]) => ({ path, words })),
  ...extra,
});
const context = (files, extra) => contextFromReport(report(files, extra));

const ttl = context([['src/cartservice/src/cartstore/RedisCartStore.cs', 'expiry', 'cart']]);
const basket = context([['src/checkoutservice/basket.go', 'get', 'cart', 'basket']]);
const alerts = context([['terraform/memorystore-alerts.tf', 'evicted', 'keys']]);
const images = context([['src/imageservice/cache.go', 'redis', 'thumbnail']]);
const email = context([['src/checkoutservice/email.go', 'subject', 'receipt']]);

test('changing the component that stores carts is a direct hit', () => {
  assert.deepEqual(codeLink(change, ttl), {
    kind: 'direct',
    tech: 'redis',
    path: ['cartservice', 'redis'],
    files: ['src/cartservice/src/cartstore/RedisCartStore.cs'],
  });
});

test('infrastructure owned by that component is a direct hit, whatever it says', () => {
  assert.equal(codeLink(change, alerts)?.kind, 'direct');
});

test('a caller that touches cart code is a downstream hit', () => {
  assert.deepEqual(codeLink(change, basket), {
    kind: 'downstream',
    tech: 'redis',
    path: ['checkoutservice', 'cartservice', 'redis'],
    files: ['src/checkoutservice/basket.go'],
  });
});

test('a caller changing something unrelated to carts is left alone', () => {
  assert.equal(codeLink(change, email), null);
});

test('another service using the same technology for something else is left alone', () => {
  assert.equal(codeLink(change, images), null);
});

test('a decision that drops no technology in the map links nothing', () => {
  const wording = { before: 'Show carts in the header', after: 'Show carts in the sidebar' };
  assert.equal(codeLink(wording, ttl), null);
});

test('no code context means no link', () => {
  assert.equal(codeLink(change, undefined), null);
});

test('a report records what it uses, so Jira search can find it', () => {
  assert.deepEqual(basket.uses, ['redis']);
  assert.deepEqual(ttl.uses, ['redis']);
  assert.deepEqual(context([['README.md', 'cart']]).uses, []);
});

test('a malformed report is refused', () => {
  assert.throws(() => contextFromReport({}), /report/);
  assert.throws(() => contextFromReport(report([], { stage: 'banana' })), /stage/);
  assert.throws(() => contextFromReport(report([], { map: null })), /map/);
});

test('later reports add files and never move the stage backwards', () => {
  const live = context([['terraform/memorystore.tf', 'replica']], { stage: 'live', environment: 'Production' });
  const merged = mergeContext(mergeContext(ttl, live), basket);
  assert.equal(merged.stage, 'live');
  assert.equal(merged.environment, 'Production');
  assert.deepEqual(
    merged.touches.map((t) => t.name).sort(),
    ['cartservice', 'checkoutservice'],
  );
  assert.deepEqual(merged.touches.find((t) => t.name === 'cartservice').files.sort(), [
    'src/cartservice/src/cartstore/RedisCartStore.cs',
    'terraform/memorystore.tf',
  ]);
});

test('stored context stays small enough for an issue property', () => {
  const files = Array.from({ length: 500 }, (_, i) => [`src/cartservice/f${i}.cs`, ...Array.from({ length: 60 }, (_, j) => `word${i}x${j}`)]);
  assert.ok(JSON.stringify(context(files)).length < 30000);
});

test('what to do depends on how the code is linked and how far it got', () => {
  const direct = codeLink(change, ttl);
  const downstream = codeLink(change, basket);
  assert.equal(decide(direct, 'live').action, 'Plan a migration');
  assert.equal(decide(direct, 'deployed').action, 'Do not promote');
  assert.equal(decide(direct, 'merged').action, 'Plan a follow-up');
  assert.equal(decide(direct, 'review').action, 'Hold the merge');
  assert.equal(decide(direct, 'none').action, 'Rewrite the ticket');
  assert.equal(decide(downstream, 'live').action, 'Add to the migration test plan');
  assert.equal(decide(downstream, 'deployed').action, 'Re-test before promoting');
  assert.equal(decide(downstream, 'review').action, 'Re-test before merging');
  assert.equal(decide(null, 'none').action, 'Read the ticket');
});

test('the reason names the path through the architecture', () => {
  assert.match(decide(codeLink(change, basket), 'review').why, /checkoutservice → cartservice → redis/);
});

const issue = (summary, code, fields = {}) => ({
  key: 'OB-1',
  fields: { summary, ...fields },
  properties: code ? { 'ripple-code': code } : {},
});
const done = { status: { name: 'Done', statusCategory: { key: 'done' } } };

test('code context flags a ticket whose words never mention the decision', () => {
  assert.equal(scoreIssue(change, issue('Speed up checkout'), '1'), null);
  const flagged = scoreIssue(change, issue('Speed up checkout', basket), '1');
  assert.equal(flagged.level, 'likely');
  assert.match(flagged.evidence.join('\n'), /Code: checkoutservice → cartservice → redis \(src\/checkoutservice\/basket.go\)/);
});

test('a finished ticket is flagged when its code is in the blast path', () => {
  assert.ok(scoreIssue(change, issue('Add cart failover', alerts, done), '1'));
});

test('a finished ticket that shipped no code is left alone', () => {
  const text = issue('Write up how we store shopping carts in Redis', null, done);
  assert.equal(scoreIssue(change, text, '1'), null);
});

test('a finished ticket with a pull request is judged on its words', () => {
  const text = { ...issue('Add Redis failover for shopping carts', null, done), shipped: true };
  assert.ok(scoreIssue(change, text, '1'));
});
