import { randomUUID } from 'node:crypto';
import { contextFromReport, SAMPLE_REPO } from './core/code.js';
import { SAMPLE_COMMIT, SAMPLE_FILES, SAMPLE_SOURCE } from './sample-code.js';

const SPACE_ID = /^\d+$/;
const PROJECT_KEY = /^[A-Z][A-Z0-9_]*$/;
const PAGE_ID = /^\d+$/;
const ISSUE_KEY = /^[A-Z][A-Z0-9_]*-\d+$/;

/**
 * A common incident at scale: a company keeps European customers' personal data in a
 * US region, a transfer ruling lands, and the data has to move. Changing the decision
 * takes one word. The work that already follows it is spread over several teams.
 */
export const SAMPLE = {
  title: 'EU customer data residency',
  intro: [
    'Personal data of our European customers is covered by GDPR. In 2023 Meta was fined 1.2 billion euros for moving this kind of data to the United States.',
    'Every team that stores, copies or reads EU customer data builds against the decision below.',
  ],
  before: 'Store EU customer data in AWS Virginia',
  after: 'Store EU customer data in AWS Frankfurt',
  // A word that every issue Ripple should flag contains, to tell when Jira search has caught up.
  indexedBy: 'customer',
  issues: [
    {
      summary: 'Save new EU customer signups to AWS Virginia',
      text: 'The new signup form writes name, email and address of every EU customer to the main database in AWS Virginia, as agreed on the decision page.',
      linked: true,
      flagged: true,
      code: { stage: 'review', file: 'sample/signup/save-profile.js', words: ['signup', 'profile'] },
    },
    {
      summary: 'Nightly backup of EU customer data',
      text: 'Copies all 4.2 million EU customer records to an S3 bucket in AWS Virginia at 02:00 every night.',
      flagged: true,
      code: { stage: 'live', environment: 'Production', file: 'sample/backups/nightly.js', words: ['backup'] },
    },
    {
      summary: 'Store EU customer invoices for the new billing service',
      text: 'Invoices carry the name and home address of the customer. The billing service keeps them in AWS Virginia. Release is planned for Friday.',
      flagged: true,
      code: { stage: 'deployed', environment: 'Staging', file: 'sample/billing/invoices.js', words: ['invoice'] },
    },
    {
      summary: 'Send EU customer activity to the analytics warehouse',
      text: 'Hourly export of EU customer activity to our data warehouse in AWS Virginia, for the growth dashboards.',
      flagged: true,
      code: { stage: 'merged', file: 'sample/analytics/export.js', words: ['export', 'activity'] },
    },
    // Never names the region. Only its code gives it away: it reads from the database that moves.
    {
      summary: 'Show order history in the support dashboard',
      text: 'Support agents should see the past orders of an EU customer as soon as they open a chat.',
      flagged: true,
      code: { stage: 'live', environment: 'Production', file: 'sample/support/order-history.js', words: ['customer', 'order'], find: 'database' },
    },
    // No code at all. A promise about to be made in writing.
    {
      summary: 'Answer the security questionnaire from our largest bank customer',
      text: 'Question 14 asks where we store EU customer data. Draft answer: AWS Virginia. Due back to the bank on Monday.',
      flagged: true,
    },
    // Says nothing about the decision, but cannot ship until the first issue does.
    {
      summary: 'Launch in Germany on 15 January',
      text: 'Press release, paid campaign and onboarding emails. Starts as soon as signup is ready.',
      blockedBy: 0,
    },
    // Names the old region and has nothing to do with personal data. A keyword search would flag it.
    {
      summary: 'Move product photos to a CDN in Virginia',
      text: 'Product photos load slowly for shoppers on the US east coast.',
    },
  ],
};

// What a pipeline would have reported for an issue's code, made up for the sample and named so.
const stored = (path) => ({ paths: [path], uses: ['virginia'], about: ['eu', 'customer', 'data'] });
const SAMPLE_MAP = {
  components: {
    'signup-service (sample)': stored('sample/signup/'),
    'backup-job (sample)': stored('sample/backups/'),
    'billing-service (sample)': stored('sample/billing/'),
    'analytics-export (sample)': stored('sample/analytics/'),
    'customer-db (sample)': stored('sample/customer-db/'),
    'support-dashboard (sample)': { paths: ['sample/support/'], uses: [], about: ['support'], calls: ['customer-db (sample)'] },
  },
};

// What a pipeline reports as the changed lines: here, the lines of the public sample repository that
// match, grouped into ranges. The support ticket never names the region, so its lines are the ones
// that read from the shared database.
const OLD_REGION = /virginia/i;
const SHARED_DATABASE = /customerDb\.query/;
function rangesIn(file, pattern) {
  const ranges = [];
  for (const [index, line] of SAMPLE_FILES[file].split('\n').entries()) {
    if (!pattern.test(line)) continue;
    const last = ranges.at(-1);
    if (last && last[1] === index) last[1] = index + 1;
    else ranges.push([index + 1, index + 1]);
  }
  return ranges;
}

const sampleCode = ({ stage, environment = '', file, words, find }) =>
  contextFromReport({
    repo: SAMPLE_REPO,
    source: SAMPLE_SOURCE,
    stage,
    environment,
    map: SAMPLE_MAP,
    files: [{ path: file, words, ranges: rangesIn(file, find === 'database' ? SHARED_DATABASE : OLD_REGION), commit: SAMPLE_COMMIT }],
  });

const paragraph = (content) => ({ type: 'paragraph', content });
const text = (value, marks) => ({ type: 'text', text: value, ...(marks && { marks }) });

function pageDoc(decisionId, decision) {
  return {
    type: 'doc',
    version: 1,
    content: [
      ...SAMPLE.intro.map((line) => paragraph([text(line)])),
      { type: 'heading', attrs: { level: 2 }, content: [text('Decision')] },
      {
        type: 'decisionList',
        attrs: { localId: randomUUID() },
        content: [{ type: 'decisionItem', attrs: { localId: decisionId, state: 'DECIDED' }, content: [text(decision)] }],
      },
      paragraph([text('Sample data from Ripple. The company, its tickets and their code are made up.', [{ type: 'em' }])]),
    ],
  };
}

function issueDoc(issue, pageUrl) {
  const content = [paragraph([text(issue.text)])];
  if (issue.linked && pageUrl) {
    content.push(paragraph([text('Design page', [{ type: 'link', attrs: { href: pageUrl } }])]));
  }
  return { type: 'doc', version: 1, content };
}

/** Swaps the wording of one decision, keeping its ID so Ripple sees a change. */
function withDecision(doc, decisionId, decision) {
  const visit = (node) => {
    if (node.type === 'decisionItem' && node.attrs?.localId === decisionId) {
      return { ...node, content: [text(decision)] };
    }
    return node.content ? { ...node, content: node.content.map(visit) } : node;
  };
  return visit(doc);
}

/**
 * The sample data button: a decision page and the issues built on it, made as the
 * person who pressed it, then one edit of the decision. Only pages it made
 * itself can be edited this way.
 */
export function createSample({ api, store, service, now = () => new Date().toISOString() }) {
  async function targets() {
    const [spaces, projects] = await Promise.all([api.userSpaces(), api.userProjects()]);
    return { spaces, projects };
  }

  async function load({ spaceId, projectKey } = {}) {
    if (!SPACE_ID.test(spaceId ?? '')) throw new Error('Pick a Confluence space');
    if (!PROJECT_KEY.test(projectKey ?? '')) throw new Error('Pick a Jira project');

    const decisionId = randomUUID();
    // Confluence titles are unique within a space, so a later run needs a title of its own.
    let title = SAMPLE.title;
    let page;
    try {
      page = await api.createUserPage(spaceId, title, pageDoc(decisionId, SAMPLE.before));
    } catch {
      title = `${SAMPLE.title} (Ripple sample ${now().slice(0, 19).replace('T', ' ')})`;
      page = await api.createUserPage(spaceId, title, pageDoc(decisionId, SAMPLE.before));
    }
    // Remembered before anything else, so this page can be cleaned up or retried.
    await store.saveSample(page.id, { title, decisionId, issueKeys: [], projectKey, createdAt: now() });

    const issueTypeId = await api.userIssueType(projectKey);
    const issueKeys = [];
    for (const issue of SAMPLE.issues) {
      issueKeys.push(await api.createUserIssue(projectKey, issueTypeId, issue.summary, issueDoc(issue, page.url)));
    }
    await store.saveSample(page.id, { title, decisionId, issueKeys, projectKey, createdAt: now() });
    for (const [index, issue] of SAMPLE.issues.entries()) {
      if (!issue.code) continue;
      try {
        await api.writeCode(issueKeys[index], sampleCode(issue.code));
      } catch (error) {
        // Without it the issues are still flagged, on their wording alone.
        console.warn(error.message);
      }
    }
    for (const [index, issue] of SAMPLE.issues.entries()) {
      if (issue.blockedBy === undefined) continue;
      try {
        await api.userBlockIssue(issueKeys[issue.blockedBy], issueKeys[index]);
      } catch (error) {
        // A site can rename or remove the link type. The rest of the sample still works.
        console.warn(error.message);
      }
    }
    return { pageId: page.id, pageUrl: page.url, title, issueKeys, decision: SAMPLE.before };
  }

  async function change({ pageId } = {}) {
    if (!PAGE_ID.test(pageId ?? '')) throw new Error('Unknown sample page');
    const sample = await store.getSample(pageId);
    if (!sample) throw new Error('Ripple only edits pages its sample button made');
    if (sample.changedAt) throw new Error('This sample decision has already changed. Load the sample again to start over.');
    const page = await api.userPage(pageId);
    if (!page) throw new Error('You do not have access to the sample page');

    // New issues take a moment to reach Jira search. Editing before then
    // would record the change with nothing found, so wait for them first.
    const keys = sample.issueKeys.filter((key) => ISSUE_KEY.test(key));
    if (keys.length) {
      const found = await api.searchIssues(`issuekey in (${keys.join(', ')}) AND text ~ "${SAMPLE.indexedBy}"`);
      if (found.length < SAMPLE.issues.filter((issue) => issue.flagged).length) return { ready: false };
    }

    const doc = withDecision(page.doc, sample.decisionId, SAMPLE.after);
    await api.updateUserPage(pageId, {
      title: page.title,
      version: page.version + 1,
      doc,
      message: 'Ripple sample: changed the decision',
    });
    await store.saveSample(pageId, { ...sample, changedAt: now() });
    // The page trigger does this too. Running it here shows the result at once,
    // and whichever run is second finds nothing new to record.
    await service.analyzePage(pageId);
    // Read from the issues themselves, so it does not matter which run recorded it.
    const found = [];
    for (const key of keys) {
      const entries = await api.readImpacts(key);
      if (entries.some((e) => e.pageId === pageId)) found.push(key);
    }
    return { ready: true, decision: SAMPLE.after, found };
  }

  return { targets, load, change };
}
