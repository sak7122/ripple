const paragraph = (text, marks) => ({ type: 'paragraph', content: [{ type: 'text', text, ...(marks && { marks }) }] });

/** A link to the page that gives nothing away: the usual Confluence URL ends in the page title. */
function neutralUrl(pageUrl, pageId) {
  if (!URL.canParse(pageUrl ?? '')) return null;
  return `${new URL(pageUrl).origin}/wiki/pages/viewpage.action?pageId=${encodeURIComponent(pageId)}`;
}

/**
 * The comment Ripple posts when someone confirms an impact. A Jira comment is
 * readable by everyone who can see the issue, which may be more people than can
 * see the Confluence page, so the page's title and wording are left out unless
 * the person confirming asks for them.
 */
export function commentDoc(change, { includeWording = false } = {}) {
  const content = [];
  if (includeWording) {
    content.push(
      paragraph(`Ripple: a decision this issue depends on changed on "${change.pageTitle}".`),
      paragraph(`Before: ${change.before}`),
      paragraph(change.after ? `Now: ${change.after}` : 'The decision was removed from the page.'),
    );
  } else {
    content.push(paragraph('Ripple: a decision this issue depends on has changed. The old and new wording are on the decision page, for anyone who can open it.'));
  }
  if (change.decision) {
    const { action, why, reason = why } = change.decision;
    content.push(paragraph(`What to do: ${action}. ${includeWording ? why : reason}`));
  }
  const href = neutralUrl(change.pageUrl, change.pageId);
  if (href) content.push(paragraph('Open the decision page', [{ type: 'link', attrs: { href } }]));
  return { type: 'doc', version: 1, content };
}
