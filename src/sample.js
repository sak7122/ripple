import { randomUUID } from 'node:crypto';
import { contextFromReport } from './core/code.js';

const SPACE_ID = /^\d+$/;
const PROJECT_KEY = /^[A-Z][A-Z0-9_]*$/;
const PAGE_ID = /^\d+$/;
const ISSUE_KEY = /^[A-Z][A-Z0-9_]*-\d+$/;

export const SAMPLE = {
  title: 'Payments API design',
  before: 'Use REST for the payments API',
  after: 'Use gRPC for the payments API',
  // The first two follow the old decision. The third is unrelated and should
  // be left alone. The last does not mention the decision either, but waits
  // for the first, so it shows up in that issue's blast radius.
  issues: [
    {
      summary: 'Build REST endpoints for the payments API',
      text: 'Add REST endpoints for refunds and captures in the payments API, as agreed on the design page.',
      linked: true,
      code: { stage: 'review', file: 'sample/payments-api/refunds.js' },
    },
    {
      summary: 'Send refund status to merchants from the payments API',
      text: 'Merchants poll a REST endpoint in the payments API to see whether a refund has gone through.',
      code: { stage: 'live', environment: 'Production', file: 'sample/payments-api/status.js' },
    },
    {
      summary: 'Plan the team offsite agenda',
      text: 'Draft the agenda and book a room for the offsite.',
    },
    {
      summary: 'Announce refunds to launch partners',
      text: 'Email the launch partners once refunds are ready.',
      blockedBy: 0,
    },
  ],
};

// What a pipeline would have reported for an issue's code, made up for the sample and named so.
const SAMPLE_MAP = {
  components: {
    'payments-api (sample)': { paths: ['sample/payments-api/'], uses: ['rest'], about: ['payments', 'api'] },
  },
};
const sampleCode = ({ stage, environment = '', file }) =>
  contextFromReport({ repo: 'Ripple sample data', stage, environment, map: SAMPLE_MAP, files: [{ path: file, words: ['refund'] }] });

const paragraph = (content) => ({ type: 'paragraph', content });
const text = (value, marks) => ({ type: 'text', text: value, ...(marks && { marks }) });

function pageDoc(decisionId, decision) {
  return {
    type: 'doc',
    version: 1,
    content: [
      paragraph([text('Sample data from Ripple. The decision below is what the Jira issues were planned against.')]),
      {
        type: 'decisionList',
        attrs: { localId: randomUUID() },
        content: [{ type: 'decisionItem', attrs: { localId: decisionId, state: 'DECIDED' }, content: [text(decision)] }],
      },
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
 * The sample data button: a decision page and four issues, made as the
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
    // Confluence titles are unique within a space, so each run gets its own.
    const title = `${SAMPLE.title} (Ripple sample ${now().slice(0, 16).replace('T', ' ')})`;
    const page = await api.createUserPage(spaceId, title, pageDoc(decisionId, SAMPLE.before));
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
      const found = await api.searchIssues(`issuekey in (${keys.join(', ')}) AND text ~ "payments"`);
      if (found.length < 2) return { ready: false };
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
