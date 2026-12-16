/** What to tell someone whose site cannot hold the sample data yet, or null if it can. */
export function missingTargets({ spaces, projects }) {
  if (!spaces.length && !projects.length) {
    return 'This site has no Confluence space or Jira project you can use yet. Create one of each, then open this again.';
  }
  if (!spaces.length) {
    return 'This site has no Confluence space you can use yet. Create a space in Confluence, then open this again.';
  }
  if (!projects.length) {
    return 'This site has no Jira project you can use yet. Create a project in Jira, then open this again.';
  }
  return null;
}
