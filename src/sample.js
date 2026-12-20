import { randomUUID } from 'node:crypto';
import { contextFromReport, SAMPLE_REPO } from './core/code.js';
import { SAMPLE_COMMIT, SAMPLE_SOURCE } from './sample-code.js';

const SPACE_ID = /^\d+$/;
const PROJECT_KEY = /^[A-Z][A-Z0-9_]*$/;
const PAGE_ID = /^\d+$/;
const ISSUE_KEY = /^[A-Z][A-Z0-9_]*-\d+$/;

/**
 * A common incident at scale: a company runs its EU community forum on Discourse, keeps what
 * members upload in a US region, a transfer ruling lands, and the data has to move. Changing the
 * decision takes one word. The work that already follows it is spread over several teams, and the
 * region hides in settings, migrations and defaults that nobody wrote down as "Virginia".
 * The company and its tickets are made up. The code is real Discourse at one pinned commit.
 */
export const SAMPLE = {
  title: 'EU community data residency',
  intro: [
    'Our EU community forum runs on Discourse. What members post, upload and back up is personal data covered by GDPR. In 2023 Meta was fined 1.2 billion euros for moving this kind of data to the United States.',
    'Every team that stores, copies or reads that data builds against the decision below.',
  ],
  before: 'Store community data in AWS us-east-1 (Virginia)',
  after: 'Store community data in AWS eu-central-1 (Frankfurt)',
  // A word that every issue Ripple should flag contains, to tell when Jira search has caught up.
  indexedBy: 'forum',
  issues: [
    // The real migration that sets a blank S3 region to us-east-1 runs on every fresh install.
    {
      summary: 'Set up the new EU community forum',
      text: 'Fresh install of the forum from the standard image for our EU members. Run the database migrations, create the admin account and hand over to the community team.',
      linked: true,
      flagged: true,
      code: {
        stage: 'review',
        file: 'db/migrate/20150525151759_set_default_s3_region.rb',
        words: ['install', 'migration'],
        ranges: [[7, 8]],
      },
    },
    // Never names a region. The default sits in a settings file of more than five thousand lines.
    {
      summary: 'Let members attach images and files in the EU forum',
      text: 'Store avatars, screenshots and attachments in our own bucket, not on the app servers. Switch on S3 uploads and give the forum the bucket name.',
      flagged: true,
      code: {
        stage: 'live',
        environment: 'Production',
        file: 'config/site_settings.yml',
        words: ['upload', 's3'],
        ranges: [[2709, 2710]],
      },
    },
    // Posts leave for an AI model in a US region, chosen by a preset.
    {
      summary: 'Semantic search for the support forum',
      text: 'Members of the community should find answers by meaning, not only by keywords. Turn on the AI embeddings feature and index every public topic of the forum.',
      flagged: true,
      code: {
        stage: 'deployed',
        environment: 'Staging',
        file: 'plugins/discourse-ai/app/models/embedding_definition.rb',
        words: ['search', 'embedding'],
        ranges: [[71, 73]],
      },
    },
    // Does not choose a region. It builds its connection from the setting that does.
    // Every flagged ticket shares a word with the decision (here "community" or "data"), or Jira's
    // text search would never offer it to Ripple.
    {
      summary: 'Nightly backup of the forum to S3',
      text: 'Full backup of the community data in the forum, database and uploads, every night at 02:00, kept for 30 days.',
      flagged: true,
      code: {
        stage: 'merged',
        file: 'lib/backup_restore/s3_backup_store.rb',
        words: ['backup', 's3'],
        ranges: [[12, 12], [17, 17]],
      },
    },
    {
      summary: 'Resize images before the forum stores them',
      text: 'Large screenshots slow down the topic pages. Shrink anything over 2 MB before it is saved.',
      flagged: true,
      code: {
        stage: 'live',
        environment: 'Production',
        file: 'lib/file_store/s3_store.rb',
        words: ['image', 's3'],
        ranges: [[22, 30]],
      },
    },
    // No code at all. A promise about to be made in writing.
    {
      summary: 'Answer the data-processing questionnaire from our largest enterprise customer',
      text: 'Question 14 asks where the forum stores EU community data. Draft answer: AWS us-east-1. Due back to the customer on Monday.',
      flagged: true,
    },
    // Says nothing about the decision, but cannot ship until the first issue does.
    {
      summary: 'Open the EU community on 15 January',
      text: 'Announcement, welcome emails and moderator onboarding for the forum. Starts as soon as the new forum is set up.',
      blockedBy: 0,
    },
    // Names the old region and has nothing to do with personal data. A keyword search would flag it.
    {
      summary: 'Move docs images to a CDN in Virginia',
      text: 'Pages of the public docs load slowly for readers on the US east coast.',
    },
  ],
};

// What a pipeline would have reported for each component, made up for the sample and named so.
// A team keeps this in a ripple.json next to its code. It says which parts use the old region
// (here written as the region code, as the decision words it) and which parts only call them.
const uses = (...paths) => ({ paths, uses: ['us-east-1'], about: ['community', 'data'] });
const SAMPLE_MAP = {
  components: {
    'fresh-install (sample)': uses('db/migrate/'),
    'forum-settings (sample)': uses('config/site_settings.yml'),
    'ai-embeddings (sample)': uses('plugins/discourse-ai/'),
    'upload-storage (sample)': { paths: ['lib/s3_helper.rb'], uses: ['us-east-1'], about: ['community', 'data', 's3'] },
    'backup-store (sample)': { paths: ['lib/backup_restore/'], uses: [], about: ['backup'], calls: ['upload-storage (sample)'] },
    'image-pipeline (sample)': { paths: ['lib/file_store/'], uses: [], about: ['image'], calls: ['upload-storage (sample)'] },
  },
};

// What a pipeline reports as the changed lines of the pull request: here, the lines of the public
// Discourse repository that carry the region, or build the connection from the setting that holds it.
const sampleCode = ({ stage, environment = '', file, words, ranges }) =>
  contextFromReport({
    repo: SAMPLE_REPO,
    source: SAMPLE_SOURCE,
    stage,
    environment,
    map: SAMPLE_MAP,
    files: [{ path: file, words, ranges, commit: SAMPLE_COMMIT }],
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
      paragraph([text('Sample data from Ripple. The company and its tickets are made up. The code is real: Discourse (GPL-2.0), github.com/discourse/discourse.', [{ type: 'em' }])]),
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
