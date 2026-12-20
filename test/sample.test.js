import test from 'node:test';
import assert from 'node:assert/strict';
import { extractDecisions } from '../src/core/decisions.js';
import { createSample, SAMPLE } from '../src/sample.js';
import { createService } from '../src/service.js';

/** Fake Confluence and Jira that keep what the sample button creates. */
function setup() {
  const state = { indexed: true, pages: new Map(), issues: new Map(), properties: new Map(), code: new Map(), edits: 0, searches: [], links: [], failLink: false, failCode: false, indexedCount: Infinity };
  const page = (id, version) => {
    const versions = state.pages.get(id);
    if (!versions) return null;
    const v = version ?? versions.docs.length;
    return { title: versions.title, version: v, url: `https://x/wiki/spaces/S/pages/${id}`, doc: versions.docs[v - 1] };
  };
  const asSearchHit = ([key, fields]) => ({ key, fields, properties: { 'ripple-code': state.code.get(key) } });
  const api = {
    writeCode: async (key, code) => {
      if (state.failCode) throw new Error('property refused');
      state.code.set(key, structuredClone(code));
    },
    userImpactedIssues: async () => [...state.properties].map(([key, entries]) => ({
      id: key.split('-')[1], key, summary: state.issues.get(key).summary, description: state.issues.get(key).description, issueStatus: 'To Do', entries: structuredClone(entries), code: state.code.get(key),
    })),
    userSpaces: async () => [{ id: '7', key: 'S', name: 'Team' }],
    userProjects: async () => [{ key: 'PAY', name: 'Payments' }],
    createUserPage: async (spaceId, title, doc) => {
      if ([...state.pages.values()].some((p) => p.title === title)) throw new Error('A page with this title already exists');
      const id = String(500 + state.pages.size);
      state.pages.set(id, { title, docs: [structuredClone(doc)] });
      return { id, url: `https://x/wiki/spaces/S/pages/${id}` };
    },
    updateUserPage: async (id, { version, doc }) => {
      const versions = state.pages.get(id);
      assert.equal(version, versions.docs.length + 1);
      versions.docs.push(structuredClone(doc));
      state.edits += 1;
    },
    userIssueType: async () => '10001',
    createUserIssue: async (project, type, summary, description) => {
      const key = `${project}-${state.issues.size + 1}`;
      state.issues.set(key, { summary, description, status: { name: 'To Do' } });
      return key;
    },
    userBlockIssue: async (blocker, blocked) => {
      if (state.failLink) throw new Error('no Blocks link type');
      state.links.push(`${blocker} blocks ${blocked}`);
    },
    getPage: async (id, version) => page(id, version),
    userPage: async (id, version) => page(id, version),
    searchIssues: async (jql) => {
      if (jql.startsWith('issuekey in')) return state.indexed ? [...state.issues].slice(0, state.indexedCount).map(asSearchHit) : [];
      state.searches.push(jql);
      return [...state.issues].map(asSearchHit);
    },
    taggedIssues: async () => [...state.properties].filter(([, e]) => e.length).map(([key]) => key),
    readImpacts: async (key) => structuredClone(state.properties.get(key) ?? []),
    writeImpacts: async (key, entries) => state.properties.set(key, structuredClone(entries)),
  };
  const kept = new Map();
  const store = {
    getSnapshot: async (id) => kept.get(`page:${id}`),
    saveSnapshot: async (id, s) => kept.set(`page:${id}`, s),
    getImpacted: async (p, d) => kept.get(`decision:${p}:${d}`),
    saveImpacted: async (p, d, keys) => kept.set(`decision:${p}:${d}`, keys),
    getSample: async (id) => kept.get(`sample:${id}`),
    saveSample: async (id, s) => kept.set(`sample:${id}`, s),
  };
  const service = createService({ api, store });
  return { sample: createSample({ api, store, service }), service, api, state, page };
}

/** An open issue that was already on the site and matches the sample decision. */
function addBystander(state, key, region = 'Virginia') {
  state.issues.set(key, { summary: `Store community data exports in AWS ${region}`, status: { name: 'To Do' } });
}

const FLAGGED = ['PAY-1', 'PAY-2', 'PAY-3', 'PAY-4', 'PAY-5', 'PAY-6'];

test('the sample flags the six issues that depend on where the data is kept, and nothing else', async () => {
  const { sample, service, state, page } = setup();
  const loaded = await sample.load({ spaceId: '7', projectKey: 'PAY' });
  assert.deepEqual(loaded.issueKeys, [...FLAGGED, 'PAY-7', 'PAY-8']);
  assert.equal(extractDecisions(page(loaded.pageId).doc)[0].text, SAMPLE.before);

  const outcome = await sample.change({ pageId: loaded.pageId });
  assert.equal(outcome.ready, true);
  assert.deepEqual(outcome.found, FLAGGED);
  assert.equal(extractDecisions(page(loaded.pageId).doc)[0].text, SAMPLE.after);
  assert.equal(state.properties.get('PAY-1')[0].level, 'likely');
  const [seen] = await service.listForViewer();
  assert.ok(seen.impacts.find((i) => i.key === 'PAY-1').evidence.includes('Links to the decision page'));
});

test('a ticket that names the old region but holds no community data is left alone', async () => {
  const { sample, state } = setup();
  const { pageId } = await sample.load({ spaceId: '7', projectKey: 'PAY' });
  assert.match(state.issues.get('PAY-8').summary, /Virginia/);
  await sample.change({ pageId });
  assert.equal(state.properties.get('PAY-8'), undefined);
});

test('a ticket that never names the old region is flagged through its code', async () => {
  const { sample, service, state } = setup();
  const { pageId } = await sample.load({ spaceId: '7', projectKey: 'PAY' });
  for (const key of ['PAY-2', 'PAY-3', 'PAY-4', 'PAY-5']) {
    assert.doesNotMatch(JSON.stringify(state.issues.get(key)), /Virginia|us-east-1/i, `${key} names no region`);
  }
  await sample.change({ pageId });
  const [seen] = await service.listForViewer();
  const byKey = (key) => seen.impacts.find((i) => i.key === key).code.path;
  // Straight to the code that holds the region.
  assert.deepEqual(byKey('PAY-2'), ['forum-settings (sample)', 'us-east-1']);
  // Through the code it calls: backups and image storage build their connection from the region setting.
  assert.deepEqual(byKey('PAY-4'), ['backup-store (sample)', 'upload-storage (sample)', 'us-east-1']);
  assert.deepEqual(byKey('PAY-5'), ['image-pipeline (sample)', 'upload-storage (sample)', 'us-east-1']);
});

test('the sample never flags issues it did not create', async () => {
  const { sample, state } = setup();
  const { pageId, issueKeys } = await sample.load({ spaceId: '7', projectKey: 'PAY' });
  addBystander(state, 'PAY-99');
  addBystander(state, 'OPS-1');

  await sample.change({ pageId });
  const flagged = [...state.properties].filter(([, entries]) => entries.length).map(([key]) => key);
  assert.deepEqual(flagged.sort(), issueKeys.slice(0, 6));
});

test('a later edit of a sample page stays limited to its own issues', async () => {
  const { sample, service, api, state, page } = setup();
  const { pageId, issueKeys } = await sample.load({ spaceId: '7', projectKey: 'PAY' });
  await sample.change({ pageId });
  addBystander(state, 'PAY-99', 'Frankfurt');

  const current = page(pageId);
  const doc = structuredClone(current.doc);
  doc.content.find((node) => node.type === 'decisionList').content[0].content[0].text = 'Store community data in AWS Dublin';
  await api.updateUserPage(pageId, { version: current.version + 1, doc });
  const changes = await service.analyzePage(pageId);

  assert.equal(changes.length, 1);
  assert.ok(changes[0].impacts.every((i) => issueKeys.includes(i.key)));
  assert.equal(state.properties.get('PAY-99'), undefined);
});

test('the search for a sample page is limited to its project, so a busy site cannot crowd it out', async () => {
  const { sample, state } = setup();
  const { pageId } = await sample.load({ spaceId: '7', projectKey: 'PAY' });
  await sample.change({ pageId });
  assert.ok(state.searches.length > 0);
  for (const jql of state.searches) assert.match(jql, /^project = "PAY" AND statusCategory != Done AND /);
});

test('waits for Jira to index the new issues before changing the decision', async () => {
  const { sample, state } = setup();
  const { pageId } = await sample.load({ spaceId: '7', projectKey: 'PAY' });
  state.indexed = false;
  assert.deepEqual(await sample.change({ pageId }), { ready: false });
  assert.equal(state.edits, 0);
  state.indexed = true;
  assert.equal((await sample.change({ pageId })).ready, true);
});

test('waits until every issue it expects to flag can be found', async () => {
  const { sample, state } = setup();
  const { pageId } = await sample.load({ spaceId: '7', projectKey: 'PAY' });
  state.indexedCount = 5;
  assert.deepEqual(await sample.change({ pageId }), { ready: false });
  assert.equal(state.edits, 0);
});

test('the decision page is named after the decision, with nothing added', async () => {
  const { sample } = setup();
  const { title } = await sample.load({ spaceId: '7', projectKey: 'PAY' });
  assert.equal(title, 'EU community data residency');
});

test('a second sample in the same space gets a title of its own', async () => {
  const { sample } = setup();
  await sample.load({ spaceId: '7', projectKey: 'PAY' });
  const second = await sample.load({ spaceId: '7', projectKey: 'PAY' });
  assert.match(second.title, /^EU community data residency \(Ripple sample \d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\)$/);
});

test('only edits a page the sample made, and only once', async () => {
  const { sample, state } = setup();
  await assert.rejects(sample.change({ pageId: '999' }), /only edits pages its sample button made/);
  await assert.rejects(sample.change({ pageId: '1 OR 1=1' }), /Unknown sample page/);
  const { pageId } = await sample.load({ spaceId: '7', projectKey: 'PAY' });
  await sample.change({ pageId });
  await assert.rejects(sample.change({ pageId }), /already changed/);
  assert.equal(state.edits, 1);
});

test('refuses a space or project it cannot use', async () => {
  const { sample, state } = setup();
  await assert.rejects(sample.load({ spaceId: 'abc', projectKey: 'PAY' }), /Pick a Confluence space/);
  await assert.rejects(sample.load({ spaceId: '7', projectKey: 'pay" OR 1' }), /Pick a Jira project/);
  assert.equal(state.pages.size, 0);
});

test('the sample makes later work wait on a flagged issue, so there is a blast radius to see', async () => {
  const { sample, state } = setup();
  await sample.load({ spaceId: '7', projectKey: 'PAY' });
  assert.deepEqual(state.links, ['PAY-1 blocks PAY-7']);
});

test('the sample still loads on a site with no Blocks link type', async () => {
  const { sample, state } = setup();
  state.failLink = true;
  const { pageId, issueKeys } = await sample.load({ spaceId: '7', projectKey: 'PAY' });
  assert.equal(issueKeys.length, 8);
  assert.equal((await sample.change({ pageId })).ready, true);
});

test('a judge sees what Ripple says about code, without connecting a code host', async () => {
  const { sample, service } = setup();
  const { pageId } = await sample.load({ spaceId: '7', projectKey: 'PAY' });
  await sample.change({ pageId });
  const [seen] = await service.listForViewer();
  const actions = Object.fromEntries(seen.impacts.map((i) => [i.key, i.decision.action]));
  assert.deepEqual(actions, {
    'PAY-1': 'Hold the merge',
    'PAY-2': 'Plan a migration',
    'PAY-3': 'Do not promote',
    'PAY-4': 'Re-test after the change',
    'PAY-5': 'Add to the migration test plan',
    'PAY-6': 'Read the ticket',
  });
});

test('the made-up component map is labelled as sample wherever it is shown', async () => {
  const { SAMPLE_FILES } = await import('../src/sample-code.js');
  const { sample, service } = setup();
  const { pageId } = await sample.load({ spaceId: '7', projectKey: 'PAY' });
  await sample.change({ pageId });
  const [seen] = await service.listForViewer();
  const withCode = seen.impacts.filter((impact) => impact.code);
  assert.equal(withCode.length, 5);
  for (const impact of withCode) {
    assert.match(impact.code.path[0], /\(sample\)/);
    assert.ok(impact.code.files.every((file) => file in SAMPLE_FILES), 'every file is one of the real Discourse files the sample points at');
  }
});

test('only the sample issues with code behind them get code data', async () => {
  const { sample, state } = setup();
  await sample.load({ spaceId: '7', projectKey: 'PAY' });
  assert.deepEqual([...state.code.keys()], FLAGGED.slice(0, 5));
});

test('the sample still works where Ripple cannot save code data', async () => {
  const { sample, state } = setup();
  state.failCode = true;
  const { pageId } = await sample.load({ spaceId: '7', projectKey: 'PAY' });
  // Without code, only the issue linked to the page and the one that names the region are found.
  assert.deepEqual((await sample.change({ pageId })).found, ['PAY-1', 'PAY-6']);
});

test('each sample ticket points at the lines in the public sample repository that mention the old region', async () => {
  const { SAMPLE_SOURCE, SAMPLE_COMMIT, SAMPLE_FILES } = await import('../src/sample-code.js');
  const { sample, service } = setup();
  const { pageId } = await sample.load({ spaceId: '7', projectKey: 'PAY' });
  await sample.change({ pageId });
  const [seen] = await service.listForViewer();
  for (const impact of seen.impacts.filter((i) => i.code)) {
    assert.deepEqual(impact.code.source, SAMPLE_SOURCE);
    assert.ok(impact.code.spots.length > 0);
    for (const spot of impact.code.spots) {
      assert.equal(spot.commit, SAMPLE_COMMIT);
      assert.ok(SAMPLE_FILES[spot.path], `${spot.path} is in the bundled copy`);
      const lines = SAMPLE_FILES[spot.path].split('\n');
      const asked = impact.code.focus.map((w) => w.toLowerCase());
      const shown = lines.slice(spot.from - 1, spot.to).join('\n').toLowerCase();
      assert.ok(asked.some((w) => shown.includes(w)), `${spot.path}:${spot.from} mentions ${asked}`);
    }
  }
});

test('every flagged sample ticket shares a word with the decision, or Jira search would never offer it', async () => {
  const { terms } = await import('../src/core/text.js');
  const { changedTerms } = await import('../src/core/decisions.js');
  const { removed, kept } = changedTerms({ before: SAMPLE.before, after: SAMPLE.after });
  const shared = new Set([...removed, ...kept].map((t) => t.key));
  for (const issue of SAMPLE.issues.filter((i) => i.flagged)) {
    const words = [...terms(`${issue.summary} ${issue.text}`).keys()];
    assert.ok(words.some((w) => shared.has(w)), `"${issue.summary}" shares no word with the decision`);
  }
});
