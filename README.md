# Ripple

A decision changes on a Confluence page, but open Jira work still follows the old one.
Ripple finds that work, shows why it matched, and lets a person confirm before anything is written.

## How it works

1. Write decisions with Confluence's built-in `/decision` item and publish.
2. Edit a decision and publish again.
3. Ripple compares versions, searches open Jira issues and records likely and possible impacts.
4. Review them in the **Ripple** page in Confluence or the **Ripple** panel on a Jira issue.
   *Confirm* adds a comment as you. *Not affected* dismisses it.

The Ripple Rovo agent and two actions (also exposed through `rovo:mcp`) answer questions about the same data.

Matching is rule-based (dropped wording, shared topic, links to the page), so it uses no paid LLM calls.

Forge storage is separate for Jira and Confluence, so each impact is saved on its Jira issue as the
`ripple` issue property, indexed for JQL as `ripplePage`. The property holds page and version references,
evidence taken from the issue, and the review verdict. Decision text is not copied into Jira: it is read
from Confluence as the person viewing, so page and issue permissions both apply.

## Develop

Needs Node.js (24.22.1 or later on the 24 line), Forge CLI 16 and a site with Jira and Confluence. In PowerShell use `npm.cmd` and `forge.cmd`.

```
npm install
npm test
forge register ripple     # once, writes your app ID into manifest.yml
forge deploy
forge install --demo-site
```

The app uses both products, so install it for Jira and for Confluence on the same site.

## Status

Unit tests pass for decision detection, matching, permissions and review actions.

Verified on a Cloud demo site (versions 2.2.0 to 2.4.0, 5 December 2026):

- The page-update trigger flags the dependent issues and ignores unrelated ones
- The Confluence Ripple page and the Jira issue panel show the same impacts and verdicts
- *Confirm and comment* (from the Jira panel) and *Not affected* (from the Confluence page)
- The Ripple Rovo agent in Confluence and Jira, including running a page analysis from Jira,
  which kept the verdicts already given

- A custom agent built in Rovo Studio using both Ripple tools. Studio lists them under the app
  rather than as a separate MCP server, so this does not by itself prove the `rovo:mcp` route.

Not yet verified: connecting an external MCP client (a site admin has to enable it first), and
behaviour for a second user with restricted access.

## Known limits

- Only native decision items are tracked.
- With the app installed in both products, Rovo lists two agents named Ripple.
- Matching is English-only and word-based, so it can miss rephrased work.
- A search considers at most 300 candidate issues per changed decision.
- The overview lists at most 100 affected issues, and each issue keeps its latest 10 impacts.
- Giving a verdict needs permission to edit the issue.
- Anyone who can view an issue can read its `ripple` property through the Jira API, including which
  topic words matched. It does not contain the decision text.
