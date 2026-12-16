import test from 'node:test';
import assert from 'node:assert/strict';
import { createIngest } from '../src/core/ingest.js';
import { buildReport, stageFor } from '../pipeline/ripple-report.mjs';

const map = { components: { cartservice: { paths: ['src/cartservice/'], uses: ['redis'], about: ['cart'] } } };
const report = {
  issues: ['OB-2'],
  repo: 'online-boutique',
  ref: 'OB-2-failover',
  stage: 'review',
  map,
  files: [{ path: 'src/cartservice/store.cs', words: ['cart'] }],
};
const token = 'test-token-for-unit-tests';

function setup({ secret = token, known = ['OB-2'] } = {}) {
  const stored = new Map();
  const api = {
    readCode: async (key) => (known.includes(key) ? { found: true, code: stored.get(key) } : { found: false }),
    writeCode: async (key, code) => stored.set(key, code),
  };
  const ingest = createIngest({ token: secret, api, log: () => {} });
  const send = async (body, { bearer = token, method = 'POST' } = {}) => {
    const headers = bearer === null ? {} : { authorization: [`Bearer ${bearer}`] };
    const text = typeof body === 'string' ? body : JSON.stringify(body);
    return (await ingest({ method, headers, body: text })).outputKey;
  };
  return { send, stored };
}

test('a signed report puts code context on the issue', async () => {
  const { send, stored } = setup();
  assert.equal(await send(report), 'ok');
  assert.deepEqual(stored.get('OB-2').uses, ['redis']);
});

test('a later deployment moves the same issue on', async () => {
  const { send, stored } = setup();
  await send(report);
  await send({ ...report, stage: 'live', environment: 'Production' });
  assert.equal(stored.get('OB-2').stage, 'live');
});

test('a wrong or missing token writes nothing', async () => {
  const { send, stored } = setup();
  assert.equal(await send(report, { bearer: 'guess' }), 'forbidden');
  assert.equal(await send(report, { bearer: null }), 'forbidden');
  assert.equal(stored.size, 0);
});

test('an app with no token configured accepts nobody', async () => {
  for (const secret of [undefined, '']) {
    const { send, stored } = setup({ secret });
    assert.equal(await send(report, { bearer: '' }), 'forbidden');
    assert.equal(await send(report, { bearer: 'undefined' }), 'forbidden');
    assert.equal(stored.size, 0);
  }
});

test('only POST with a sensible body is read', async () => {
  const { send, stored } = setup();
  assert.equal(await send(report, { method: 'GET' }), 'bad');
  assert.equal(await send('not json'), 'bad');
  assert.equal(await send({ ...report, stage: 'banana' }), 'bad');
  assert.equal(await send({ ...report, issues: ['../../etc'] }), 'bad');
  assert.equal(stored.size, 0);
});

test('keys that are not issues on this site are skipped', async () => {
  const { send, stored } = setup();
  assert.equal(await send({ ...report, issues: ['UTF-8', 'OB-2'] }), 'ok');
  assert.deepEqual([...stored.keys()], ['OB-2']);
});

const diff = `diff --git a/src/checkoutservice/basket.go b/src/checkoutservice/basket.go
--- a/src/checkoutservice/basket.go
+++ b/src/checkoutservice/basket.go
@@ -10,0 +11,2 @@ func main() {
+func warmBasket(ctx context.Context) { client.GetCart(ctx, user_id) }
+// one round trip
diff --git a/old/gone.tf b/old/gone.tf
deleted file mode 100644
--- a/old/gone.tf
+++ /dev/null
@@ -1 +0,0 @@
-resource "google_redis_instance" "cache" {}
`;

test('the pipeline reports changed files with the words on their changed lines', () => {
  const built = buildReport({ diff, branch: 'OB-3-faster-checkout', messages: 'OB-3 Read the basket once', map, stage: 'review', repo: 'shop' });
  assert.deepEqual(built.files.map((f) => f.path), ['src/checkoutservice/basket.go', 'old/gone.tf']);
  assert.ok(['cart', 'basket', 'user', 'warm'].every((w) => built.files[0].words.includes(w)));
  assert.ok(built.files[1].words.includes('redis'));
});

test('the pipeline takes issue keys from the branch and the commits, once each', () => {
  const built = buildReport({ diff, branch: 'OB-3-faster-checkout', messages: 'OB-3 one\nOB-9 and OB-3 again', map, stage: 'review', repo: 'shop' });
  assert.deepEqual(built.issues, ['OB-3', 'OB-9']);
});

test('the stage comes from where the pipeline is running', () => {
  assert.deepEqual(stageFor({ BITBUCKET_DEPLOYMENT_ENVIRONMENT: 'production' }), { stage: 'live', environment: 'production' });
  assert.deepEqual(stageFor({ BITBUCKET_DEPLOYMENT_ENVIRONMENT: 'staging' }), { stage: 'deployed', environment: 'staging' });
  assert.deepEqual(stageFor({ BITBUCKET_BRANCH: 'main' }), { stage: 'merged', environment: '' });
  assert.deepEqual(stageFor({ BITBUCKET_BRANCH: 'OB-3-faster-checkout' }), { stage: 'review', environment: '' });
});

test('a change inside a function is reported with the function name, which git puts in the hunk header', () => {
  const inside = `diff --git a/src/checkoutservice/main.go b/src/checkoutservice/main.go
--- a/src/checkoutservice/main.go
+++ b/src/checkoutservice/main.go
@@ -331,0 +332,2 @@ func (cs *checkoutService) getUserCart(ctx context.Context, userID string) {
+	ctx, cancel := context.WithTimeout(ctx, 400*time.Millisecond)
+	defer cancel()
`;
  const built = buildReport({ diff: inside, branch: 'OB-9-faster', messages: '', map, stage: 'review', repo: 'shop' });
  assert.ok(built.files[0].words.includes('cart'));
});
