/**
 * How far work following the old decision has travelled: not started, in review,
 * merged, deployed, or live. The further it got, the more it costs to undo, so
 * each stage comes with a different next step.
 */

const STAGES = {
  none: { label: 'No code linked yet', advice: 'Nothing to undo yet. Update the ticket before someone starts.' },
  review: { label: 'In an open pull request', advice: 'Hold the merge until the pull request is checked against the new decision.' },
  closed: { label: 'Pull request closed', advice: 'Check whether it was merged. If it was, the old approach is in the codebase.' },
  merged: { label: 'Already merged', advice: 'The old approach is in the codebase. Plan a follow-up to change it.' },
  deployed: { advice: 'The old approach is running outside production. Stop it before it is promoted.' },
  live: { label: 'Live in production', advice: 'People may already depend on the old approach. Plan a migration and warn whoever uses it.' },
  unknown: { label: 'Could not tell how far this got', advice: 'Pull requests or deployments could not be checked. Try again before deciding.' },
};

const stage = (name, extra = {}) => ({ stage: name, ...STAGES[name], ...extra });

/**
 * Pull requests as far as Jira's search can tell, for when the graph will not answer.
 * `matches` says whether the issue matches a JQL clause. Jira cannot tell a merged
 * pull request from a declined one, so both come back as closed.
 */
export async function pullsFromJira(matches) {
  if (!(await matches('development[pullrequests].all > 0'))) return [];
  const open = await matches('development[pullrequests].open > 0');
  return [{ title: open ? 'Open pull request' : 'Closed pull request', status: open ? 'open' : 'closed', url: null }];
}

const ORDER = ['review', 'merged', 'deployed', 'live'];

/**
 * The further of what Jira knows and what a pipeline reported for the issue's code.
 * Jira can lag behind a deployment, or have no code host connected at all.
 */
export function withReported(reach, code) {
  if (!code || ORDER.indexOf(reach.stage) >= ORDER.indexOf(code.stage)) return reach;
  if (code.stage === 'review') {
    return { stage: 'review', label: 'Code not merged yet', advice: 'Hold the merge until the code is checked against the new decision.' };
  }
  if (code.stage === 'deployed') return stage('deployed', { label: `Deployed to ${code.environment || 'a test environment'}` });
  return stage(code.stage);
}

export function howFar({ pulls, deployments, incomplete }) {
  const shipped = deployments.filter((d) => d.state === 'successful');
  if (shipped.some((d) => d.production)) return stage('live');

  const unread = (label) => incomplete.includes(label);
  const caveat = (name, extra = {}) => {
    const result = stage(name, extra);
    if (unread('deployments')) result.advice += ' Could not check deployments, so it may have gone further.';
    return result;
  };
  if (shipped.length) return stage('deployed', { label: `Deployed to ${shipped[0].environment || 'a test environment'}` });
  if (pulls.some((p) => p.status === 'merged')) return caveat('merged');
  if (pulls.some((p) => p.status === 'open' || p.status === 'draft')) return caveat('review');
  if (pulls.some((p) => p.status === 'closed')) return caveat('closed');
  if (unread('pull requests') || unread('deployments')) return stage('unknown');
  return stage('none');
}
