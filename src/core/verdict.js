/**
 * What a person should do about one affected issue. It depends on two things:
 * how the issue's code relates to the change, and how far that code has got.
 */

const ACTIONS = {
  direct: {
    none: ['Rewrite the ticket', 'Nobody has written the code yet.'],
    closed: ['Check what was merged', 'The pull request is closed.'],
    review: ['Hold the merge', 'This builds on the old decision and is not merged yet.'],
    merged: ['Plan a follow-up', 'This is already in the codebase.'],
    deployed: ['Do not promote', 'This is running outside production and would take the old decision live.'],
    live: ['Plan a migration', 'This is in production and people may depend on it.'],
  },
  downstream: {
    none: ['Check with the owning team', 'This calls code that the decision changes.'],
    closed: ['Check what was merged', 'This calls code that the decision changes.'],
    review: ['Re-test before merging', 'This calls code that the decision changes.'],
    merged: ['Re-test after the change', 'This is merged and calls code that the decision changes.'],
    deployed: ['Re-test before promoting', 'This is deployed and calls code that the decision changes.'],
    live: ['Add to the migration test plan', 'This is live and calls code that the decision changes.'],
  },
};

export function decide(link, stage) {
  const row = link && (ACTIONS[link.kind][stage] ?? ACTIONS[link.kind].none);
  if (!row) return { action: 'Read the ticket', why: 'Only the wording matches. No code has been linked to the change.' };
  const [action, why] = row;
  // `reason` is `why` without the route, which ends in a word from the decision.
  return { action, reason: why, why: `${why} ${link.path.join(' → ')}` };
}
