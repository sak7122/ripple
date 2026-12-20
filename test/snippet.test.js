import test from 'node:test';
import assert from 'node:assert/strict';
import { apiUrl, linesAround, scrub, snippetsFor, validSource, validSpot, webUrl } from '../src/core/snippet.js';

const source = { host: 'bitbucket', repo: 'ripple-demo/eu-customer-data' };
const commit = 'afbc73a393ff04166d6e3ae3e812028e230e2b9d';
const file = ['one', 'two', 'three', 'four', 'Virginia here', 'six', 'seven', 'eight', 'nine', 'ten'].join('\n');

test('only a Bitbucket repository is a source', () => {
  assert.equal(validSource(source), true);
  assert.equal(validSource({ ...source, host: 'gitlab' }), false);
  assert.equal(validSource({ ...source, repo: 'no-slash' }), false);
  assert.equal(validSource({ ...source, repo: '../evil/repo' }), false);
  assert.equal(validSource(null), false);
});

test('a spot is a safe relative path, a line range and a full commit hash', () => {
  assert.equal(validSpot({ path: 'sample/a.js', from: 3, to: 5, commit }), true);
  assert.equal(validSpot({ path: 'sample/a.js', from: 3, to: 5, commit: 'main' }), false);
  assert.equal(validSpot({ path: 'sample/a.js', from: 3, to: 5 }), false);
  assert.equal(validSpot({ path: '../secret', from: 1, to: 1, commit }), false);
  assert.equal(validSpot({ path: '/etc/passwd', from: 1, to: 1, commit }), false);
  assert.equal(validSpot({ path: 'a.js', from: 5, to: 3, commit }), false);
  assert.equal(validSpot({ path: 'a.js', from: 0, to: 3, commit }), false);
  assert.equal(validSpot({ path: 'a.js', from: 1.5, to: 3, commit }), false);
});

test('the file is fetched from the Bitbucket API at the reported commit', () => {
  assert.equal(
    apiUrl(source, 'sample/backups/nightly.js', commit),
    'https://api.bitbucket.org/2.0/repositories/ripple-demo/eu-customer-data/src/afbc73a393ff04166d6e3ae3e812028e230e2b9d/sample/backups/nightly.js',
  );
  assert.equal(apiUrl(source, '../x', commit), null);
  assert.equal(apiUrl(source, 'a.js', 'zzz'), null);
});

test('the link a person can click opens the same lines on Bitbucket', () => {
  assert.equal(
    webUrl(source, 'sample/backups/nightly.js', commit, 6),
    'https://bitbucket.org/ripple-demo/eu-customer-data/src/afbc73a393ff04166d6e3ae3e812028e230e2b9d/sample/backups/nightly.js#lines-6',
  );
});

test('lines around a spot carry real line numbers and two lines of context', () => {
  const { from, to, lines } = linesAround(file, { path: 'a.js', from: 5, to: 5, commit });
  assert.deepEqual([from, to], [3, 7]);
  assert.deepEqual(lines.map((l) => l.n), [3, 4, 5, 6, 7]);
  assert.deepEqual(lines.map((l) => l.changed), [false, false, true, false, false]);
  assert.equal(lines[2].text, 'Virginia here');
});

test('the context stops at the edges of the file', () => {
  const { from, to } = linesAround(file, { path: 'a.js', from: 1, to: 1, commit });
  assert.deepEqual([from, to], [1, 3]);
  assert.equal(linesAround(file, { path: 'a.js', from: 10, to: 10, commit }).to, 10);
});

test('a long changed range is cut to a readable size around the first match', () => {
  const long = Array.from({ length: 200 }, (_, i) => (i === 120 ? 'Virginia' : `line ${i + 1}`)).join('\n');
  const { lines } = linesAround(long, { path: 'a.js', from: 10, to: 190, commit }, ['virginia']);
  assert.ok(lines.length <= 14);
  assert.ok(lines.some((l) => l.n === 121 && l.match));
});

test('lines that mention the focus words are marked', () => {
  const { lines } = linesAround(file, { path: 'a.js', from: 4, to: 6, commit }, ['virginia']);
  assert.deepEqual(lines.filter((l) => l.match).map((l) => l.n), [5]);
});

test('secrets in a line are never shown, and long lines are clipped', () => {
  assert.equal(scrub("const key = 'AKIAABCDEFGHIJKLMNOP';"), '… line hidden: looks like a secret …');
  assert.equal(scrub('password = "hunter2hunter2"'), '… line hidden: looks like a secret …');
  assert.equal(scrub('-----BEGIN PRIVATE KEY-----'), '… line hidden: looks like a secret …');
  assert.equal(scrub('const region = "us-east-1";'), 'const region = "us-east-1";');
  assert.equal(scrub('x'.repeat(500)).length, 161);
});

test('snippets are built from the files the report names, one fetch per file', async () => {
  const calls = [];
  const load = async (url) => {
    calls.push(url);
    return file;
  };
  const spots = [
    { path: 'a.js', from: 5, to: 5, commit },
    { path: 'a.js', from: 8, to: 8, commit },
    { path: 'b.js', from: 2, to: 2, commit },
    { path: 'c.js', from: 1, to: 1, commit },
  ];
  const out = await snippetsFor({ source, spots, focus: ['virginia'], load });
  assert.equal(calls.length, 2);
  assert.deepEqual(out.map((s) => s.path), ['a.js', 'b.js']);
  assert.match(out[0].url, /^https:\/\/bitbucket\.org\/ripple-demo\/eu-customer-data\/src\/afbc73a3.*\/a\.js#lines-3$/);
  assert.ok(out[0].lines.length > 0);
});

test('a file that cannot be read is reported, not thrown', async () => {
  const load = async () => {
    throw new Error('HTTP 404');
  };
  const out = await snippetsFor({ source, spots: [{ path: 'a.js', from: 1, to: 1, commit }], load });
  assert.deepEqual(out.map((s) => [s.path, s.unavailable]), [['a.js', true]]);
});

test('nothing is fetched for a source or spot that is not valid', async () => {
  let called = false;
  const load = async () => {
    called = true;
    return file;
  };
  assert.deepEqual(await snippetsFor({ source: { ...source, repo: 'x' }, spots: [{ path: 'a.js', from: 1, to: 1, commit }], load }), []);
  assert.deepEqual(await snippetsFor({ source, spots: [{ path: '../a.js', from: 1, to: 1, commit }], load }), []);
  assert.deepEqual(await snippetsFor({ source: undefined, spots: [], load }), []);
  assert.equal(called, false);
});

test('of several ranges in one file, the one with the most matching lines is shown', async () => {
  const text = ['Virginia', 'a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'Virginia', 'Virginia', 'Virginia', 'i'].join('\n');
  const spots = [{ path: 'a.js', from: 1, to: 1, commit }, { path: 'a.js', from: 10, to: 12, commit }];
  const [out] = await snippetsFor({ source, spots, focus: ['virginia'], load: async () => text });
  assert.deepEqual(out.lines.filter((l) => l.match).map((l) => l.n), [10, 11, 12]);
});

const hub = { host: 'github', repo: 'sak7122/ripple-sample-repo' };

test('a GitHub repository is a source too, and any other host is not', () => {
  assert.equal(validSource(hub), true);
  assert.equal(validSource({ ...hub, host: 'gitlab' }), false);
  assert.equal(validSource({ ...hub, repo: 'x' }), false);
});

test('a GitHub file is read from the raw file host at the reported commit', () => {
  assert.equal(
    apiUrl(hub, 'sample/backups/nightly.js', commit),
    `https://raw.githubusercontent.com/sak7122/ripple-sample-repo/${commit}/sample/backups/nightly.js`,
  );
  assert.equal(apiUrl(hub, '../x', commit), null);
  assert.equal(apiUrl(hub, 'a.js', 'main'), null);
});

test('the GitHub link a person can click opens the same lines', () => {
  assert.equal(
    webUrl(hub, 'sample/backups/nightly.js', commit, 6),
    `https://github.com/sak7122/ripple-sample-repo/blob/${commit}/sample/backups/nightly.js#L6`,
  );
});

test('snippets are built from a GitHub source the same way', async () => {
  const urls = [];
  const out = await snippetsFor({
    source: hub,
    spots: [{ path: 'a.js', from: 5, to: 5, commit }],
    focus: ['virginia'],
    load: async (url) => (urls.push(url), file),
  });
  assert.match(urls[0], /^https:\/\/raw\.githubusercontent\.com\/sak7122\//);
  assert.match(out[0].url, /^https:\/\/github\.com\/sak7122\/.*#L3$/);
  assert.equal(out[0].host, 'github');
});
