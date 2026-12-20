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

const fileDiff = (path, line) => `diff --git a/${path} b/${path}
--- a/${path}
+++ b/${path}
@@ -1,0 +2 @@
+${line}
`;

test('a deployment carrying two tickets reports each ticket with only its own files', async () => {
  const { reportsFor } = await import('../pipeline/ripple-report.mjs');
  const commits = [
    { message: 'OB-3 High availability', diff: fileDiff('terraform/memorystore.tf', 'replica_count = 1') },
    { message: 'OB-6 Header badge', diff: fileDiff('src/frontend/rpc.go', 'items := getCart()') },
    { message: 'OB-3 Tidy up', diff: fileDiff('terraform/variables.tf', 'replicas = 1') },
  ];
  const reports = reportsFor({ commits, branch: 'release/production/1', map, stage: 'live', environment: 'production', repo: 'shop' });
  assert.deepEqual(reports.map((r) => [r.issues, r.stage, r.files.map((f) => f.path)]), [
    [['OB-3'], 'live', ['terraform/memorystore.tf', 'terraform/variables.tf']],
    [['OB-6'], 'live', ['src/frontend/rpc.go']],
  ]);
});

test('a commit that names no ticket belongs to the ticket in the branch name', async () => {
  const { reportsFor } = await import('../pipeline/ripple-report.mjs');
  const commits = [{ message: 'fix the test', diff: fileDiff('src/checkoutservice/main.go', 'x') }];
  const reports = reportsFor({ commits, branch: 'OB-9-speed-up-checkout', map, stage: 'review', repo: 'shop' });
  assert.deepEqual(reports.map((r) => r.issues), [['OB-9']]);
  assert.deepEqual(reportsFor({ commits, branch: 'main', map, stage: 'merged', repo: 'shop' }), []);
});

test('a deployment is compared with the previous deployment to the same place', async () => {
  const { defaultBase } = await import('../pipeline/ripple-report.mjs');
  assert.equal(defaultBase('release/production/4'), 'origin/release/production/3');
  assert.equal(defaultBase('release/staging/1'), 'origin/release/staging/0');
  assert.equal(defaultBase('main'), 'HEAD~1');
  assert.equal(defaultBase('OB-9-speed-up-checkout'), 'origin/main');
});

test('each issue a report was saved to is checked against changed decisions', async () => {
  const checked = [];
  const api = {
    readCode: async (key) => (key === 'OB-404' ? { found: false } : { found: true }),
    writeCode: async () => {},
  };
  const ingest = createIngest({ token: 's3cret', api, log: () => {}, check: async (key) => checked.push(key) });
  const body = JSON.stringify({
    issues: ['OB-1', 'OB-404'], stage: 'review', files: [], map: { components: {} },
  });
  const answer = await ingest({ method: 'POST', headers: { Authorization: ['Bearer s3cret'] }, body });
  assert.equal(answer.outputKey, 'ok');
  assert.deepEqual(checked, ['OB-1']);
});

test('a check that fails does not lose the report', async () => {
  const written = [];
  const api = { readCode: async () => ({ found: true }), writeCode: async (key) => written.push(key) };
  const ingest = createIngest({ token: 's3cret', api, log: () => {}, check: async () => { throw new Error('search down'); } });
  const body = JSON.stringify({ issues: ['OB-1', 'OB-2'], stage: 'review', files: [], map: { components: {} } });
  const answer = await ingest({ method: 'POST', headers: { Authorization: ['Bearer s3cret'] }, body });
  assert.equal(answer.outputKey, 'ok');
  assert.deepEqual(written, ['OB-1', 'OB-2']);
});

test('the pipeline reports the line ranges each commit added, and none for a deleted file', () => {
  const built = buildReport({ diff, branch: 'OB-3-x', messages: 'OB-3', map, stage: 'review', repo: 'shop' });
  assert.deepEqual(built.files[0].ranges, [[11, 12]]);
  assert.deepEqual(built.files[1].ranges, []);
});

test('each file carries the commit its line numbers are true at: the last one to change it', async () => {
  const { reportsFor } = await import('../pipeline/ripple-report.mjs');
  const hunk = (path, header, line) => `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n${header}\n+${line}\n`;
  const commits = [
    { sha: 'a'.repeat(40), message: 'OB-3 first', diff: hunk('src/cartservice/a.cs', '@@ -1,0 +2,3 @@', 'cart one') },
    { sha: 'b'.repeat(40), message: 'OB-6 other', diff: hunk('src/cartservice/a.cs', '@@ -1,0 +1 @@', 'shifted') },
    { sha: 'c'.repeat(40), message: 'OB-3 second', diff: hunk('src/cartservice/a.cs', '@@ -4 +9 @@', 'cart two') },
  ];
  const source = { host: 'bitbucket', repo: 'acme/shop' };
  const reports = reportsFor({ commits, branch: 'release/production/1', map, stage: 'live', environment: 'production', repo: 'shop', source });
  const three = reports.find((r) => r.issues[0] === 'OB-3');
  assert.deepEqual(three.source, source);
  assert.deepEqual(three.files.map((f) => [f.path, f.ranges, f.commit[0]]), [['src/cartservice/a.cs', [[9, 9]], 'c']]);
  assert.ok(['cart', 'one', 'two'].every((w) => three.files[0].words.includes(w)));
  const six = reports.find((r) => r.issues[0] === 'OB-6');
  assert.deepEqual(six.files.map((f) => [f.ranges, f.commit[0]]), [[[[1, 1]], 'b']]);
});

test('the repository comes from the pipeline, and only if it is a Bitbucket workspace/repository name', async () => {
  const { sourceFrom } = await import('../pipeline/ripple-report.mjs');
  assert.deepEqual(sourceFrom({ BITBUCKET_REPO_FULL_NAME: 'acme/shop' }), { host: 'bitbucket', repo: 'acme/shop' });
  assert.equal(sourceFrom({}), undefined);
  assert.equal(sourceFrom({ BITBUCKET_REPO_FULL_NAME: '../etc/passwd' }), undefined);
});

test('a report with line ranges is stored with them, and the code context can find the lines again', async () => {
  const { send, stored } = setup();
  const located = {
    ...report,
    source: { host: 'bitbucket', repo: 'acme/shop' },
    files: [{ path: 'src/cartservice/basket.go', words: ['cart'], ranges: [[11, 12]], commit: 'd'.repeat(40) }],
  };
  assert.equal(await send(located), 'ok');
  const touch = [...stored.values()][0].touches.find((t) => t.name === 'cartservice');
  assert.deepEqual(touch.spots, [{ path: 'src/cartservice/basket.go', from: 11, to: 12, commit: 'd'.repeat(40) }]);
});
