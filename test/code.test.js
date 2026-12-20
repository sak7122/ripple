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

test('the first real report replaces what the sample data made up', () => {
  const made = context([['src/cartservice/made-up.cs', 'basket']], { repo: 'Ripple sample data', stage: 'live', environment: 'Production' });
  const real = context([['terraform/memorystore.tf', 'replica']], { repo: 'shop', stage: 'review' });
  assert.deepEqual(mergeContext(made, real), real);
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

// Where the changed lines are, so they can be shown later. Never the code itself.
const where = { host: 'bitbucket', repo: 'acme/boutique' };
const sha = (c) => c.repeat(40);
const located = (files, extra = {}) =>
  contextFromReport({
    ...report([]),
    source: where,
    files: files.map(([path, ranges, ...words]) => ({ path, ranges, commit: sha('a'), words })),
    ...extra,
  });

test('a report that says where the lines are keeps the repository, and each range with its commit', () => {
  const found = located([['src/cartservice/cart.cs', [[12, 14], [30, 30]], 'expiry', 'cart']]);
  assert.deepEqual(found.source, where);
  assert.deepEqual(found.touches[0].spots, [
    { path: 'src/cartservice/cart.cs', from: 12, to: 14, commit: sha('a') },
    { path: 'src/cartservice/cart.cs', from: 30, to: 30, commit: sha('a') },
  ]);
});

test('a direct hit hands the lines on, with the word to look for', () => {
  const link = codeLink(change, located([['src/cartservice/cart.cs', [[12, 14]], 'expiry', 'cart']]));
  assert.equal(link.kind, 'direct');
  assert.deepEqual(link.source, where);
  assert.deepEqual(link.spots, [{ path: 'src/cartservice/cart.cs', from: 12, to: 14, commit: sha('a') }]);
  assert.deepEqual(link.focus, ['redis']);
});

test('a downstream hit looks for the words that tie the caller to the component', () => {
  const link = codeLink(change, located([['src/checkoutservice/basket.go', [[3, 9]], 'get', 'cart', 'basket']]));
  assert.equal(link.kind, 'downstream');
  assert.deepEqual(link.focus, ['cart']);
});

test('a source that is not on Bitbucket or GitHub is dropped, and so are bad ranges and files without a full commit', () => {
  const bad = located([['src/cartservice/cart.cs', [[0, 3], [5, 2], [1.5, 2], 'x'], 'cart']], { source: { ...where, host: 'gitlab' } });
  assert.equal(bad.source, undefined);
  assert.equal(bad.touches[0].spots, undefined);
  const some = located([['src/cartservice/cart.cs', [[0, 3], [5, 2], [7, 8]], 'cart']]);
  assert.deepEqual(some.touches[0].spots, [{ path: 'src/cartservice/cart.cs', from: 7, to: 8, commit: sha('a') }]);
  const noCommit = contextFromReport({ ...report([]), source: where, files: [{ path: 'src/cartservice/cart.cs', ranges: [[1, 2]], commit: 'main', words: ['cart'] }] });
  assert.equal(noCommit.touches[0].spots, undefined);
});

test('without line ranges the link is the same as before', () => {
  const link = codeLink(change, context([['src/cartservice/cart.cs', 'expiry', 'cart']]));
  assert.equal('spots' in link, false);
  assert.equal('source' in link, false);
});

test('the ranges of a later report are added, newest first, each at its own commit', () => {
  const first = located([['src/cartservice/a.cs', [[1, 2]], 'cart']]);
  const second = located([['src/cartservice/a.cs', [[5, 6]], 'cart']], {
    files: [{ path: 'src/cartservice/a.cs', ranges: [[5, 6]], commit: sha('b'), words: ['cart'] }],
  });
  const merged = mergeContext(first, second);
  assert.deepEqual(merged.touches[0].spots.map((s) => [s.from, s.commit[0]]), [[5, 'b'], [1, 'a']]);
});

test('a report with no line data keeps what is already known', () => {
  const known = located([['src/cartservice/a.cs', [[1, 2]], 'cart']]);
  const merged = mergeContext(known, context([['src/cartservice/b.cs', 'cart']]));
  assert.deepEqual(merged.source, where);
  assert.equal(merged.touches[0].spots.length, 1);
});
