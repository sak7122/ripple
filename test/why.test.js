import test from 'node:test';
import assert from 'node:assert/strict';
import { evidenceRows, languageOf, snippetView } from '../src/core/why.js';

test('evidence lines are labelled by what they show', () => {
  const rows = evidenceRows([
    'Code: analytics-export (sample) → virginia (sample/analytics/export.js)',
    'Still says "virginia": …to our data warehouse in AWS Virginia, for the growth…',
    'Links to the decision page',
    'Same topic: eu, customer, data',
    'Already mentions the new wording: frankfurt',
    'Something else',
  ]);
  assert.deepEqual(rows.map((r) => [r.label, r.text]), [
    ['In the code', 'analytics-export (sample) → virginia (sample/analytics/export.js)'],
    ['In the ticket', 'Still says "virginia": …to our data warehouse in AWS Virginia, for the growth…'],
    ['Linked', 'The ticket links to the decision page'],
    ['Same topic', 'eu, customer, data'],
    ['Careful', 'The ticket already mentions the new wording: frankfurt'],
    ['Also', 'Something else'],
  ]);
});

test('the language of a file comes from its extension, and an unknown one is plain text', () => {
  assert.equal(languageOf('a/b/c.js'), 'javascript');
  assert.equal(languageOf('x.ts'), 'typescript');
  assert.equal(languageOf('main.go'), 'go');
  assert.equal(languageOf('Dockerfile'), 'text');
  assert.equal(languageOf('weird.zzz'), 'text');
});

const snippet = {
  host: 'bitbucket',
  path: 'sample/backups/nightly.js',
  commit: 'afbc73a393ff04166d6e3ae3e812028e230e2b9d',
  url: 'https://bitbucket.org/ripple-demo/eu-customer-data/src/afbc73a/sample/backups/nightly.js#lines-9',
  from: 9,
  to: 13,
  lines: [
    { n: 9, text: '  const records = 1;', changed: false, match: false },
    { n: 10, text: '  const key = 2;', changed: false, match: false },
    { n: 11, text: '  // in AWS Virginia.', changed: true, match: true },
    { n: 12, text: '  await put(1);', changed: true, match: false },
    { n: 13, text: '  return 3;', changed: false, match: false },
  ],
};

test('a snippet is shown as its text, with the matching lines highlighted from the top of the block', () => {
  const view = snippetView(snippet);
  assert.equal(view.text, '  const records = 1;\n  const key = 2;\n  // in AWS Virginia.\n  await put(1);\n  return 3;');
  assert.equal(view.highlight, '3');
  assert.equal(view.language, 'javascript');
  assert.equal(view.title, 'sample/backups/nightly.js, lines 9 to 13');
  assert.equal(view.url, snippet.url);
  assert.equal(view.linkLabel, 'Open in Bitbucket');
  assert.equal(view.note, undefined);
});

test('adjacent matching lines become one highlighted range', () => {
  const lines = snippet.lines.map((l, i) => ({ ...l, match: i === 1 || i === 2 || i === 4 }));
  assert.equal(snippetView({ ...snippet, lines }).highlight, '2-3,5');
});

test('a snippet with no matching line highlights the changed lines instead', () => {
  const lines = snippet.lines.map((l) => ({ ...l, match: false }));
  assert.equal(snippetView({ ...snippet, lines }).highlight, '3-4');
});

test('a single line says line, not lines', () => {
  const one = { ...snippet, from: 9, to: 9, lines: [snippet.lines[0]] };
  assert.equal(snippetView(one).title, 'sample/backups/nightly.js, line 9');
});

test('a bundled copy and a file that could not be read both say so', () => {
  assert.match(snippetView({ ...snippet, bundled: true }).note, /copy that ships with Ripple/);
  const gone = snippetView({ path: 'a.js', host: 'github', url: 'https://github.com/x/y/blob/z/a.js', unavailable: true });
  assert.equal(gone.text, undefined);
  assert.match(gone.note, /could not read this file from GitHub/i);
  assert.equal(gone.url, 'https://github.com/x/y/blob/z/a.js');
});

test('the link and the note name the host the file is on', () => {
  const hub = snippetView({ ...snippet, host: 'github', bundled: true });
  assert.equal(hub.linkLabel, 'Open in GitHub');
  assert.match(hub.note, /GitHub could not be reached/);
});
