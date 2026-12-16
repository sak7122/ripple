# Ripple

A decision changes on a Confluence page, but open Jira work still follows the old one.
Ripple finds that work, shows why it matched, and lets a person confirm before anything is written.

## How it works

1. Write decisions with Confluence's built-in `/decision` item and publish.
2. Edit a decision and publish again.
3. Ripple compares versions, searches open Jira issues and records likely and possible impacts.
4. Review them in the **Ripple** page in Confluence or the **Ripple** panel on a Jira issue.
   *Confirm* adds a comment as you. *Not affected* dismisses it.
5. Press **Show blast radius** on an affected issue to see what else the change reaches, read live from
   Atlassian Teamwork Graph. It starts with **how far the old decision got**, because that decides what to do:
   no code yet, in an open pull request, merged, deployed, or live in production. Below that are linked work
   items, pull requests, deployments, linked goals, and the people who worked on the decision page. Ask the
   Rovo agent "how far did this get?" about an issue for the same answer.

Pull requests and deployments come from whatever code host is connected to Jira, such as Bitbucket. Put the
issue key in the branch name or pull request title and there is nothing to set up in Ripple.

To see it work without writing your own decision, open the **Ripple** page in Confluence and press
**Try with sample data**. It makes a decision page and four Jira issues as you, then **Change the decision**
edits the page so Ripple flags the two issues that follow the old wording and leaves the unrelated one alone.
The fourth is blocked by the first flagged issue, so it appears in that issue's blast radius.

The Ripple Rovo agent and two actions (also exposed through `rovo:mcp`) answer questions about the same data.

Matching is rule-based (dropped wording, shared topic, links to the page), so it uses no paid LLM calls.

Each impact is saved on its Jira issue as the `ripple` issue property, indexed for JQL as `ripplePage`,
so Jira and Confluence read the same data however Forge splits app storage between them. The property holds page and version references,
evidence taken from the issue, and the review verdict. Decision text is not copied into Jira: it is read
from Confluence as the person viewing, so page and issue permissions both apply.

## Develop

Needs Node.js (24.22.1 or later on the 24 line), Forge CLI 16 and a site with Jira and Confluence. In PowerShell use `npm.cmd` and `forge.cmd`.

```
npm install
npm test
forge register ripple            # once, writes your app ID into manifest.yml
forge deploy
forge install -p Jira            # Jira is the required product
forge install -p Confluence      # connects Confluence to the same installation
```

The manifest's `compatibility` block makes this one installation shared by Jira and Confluence, so an
admin installs Ripple once from its install link and connects Confluence. Rovo then lists one Ripple
agent instead of two. The required app can only be changed while the app has no installations.

Ripple requests read-only Teamwork Graph scopes, so installing it takes an organisation admin.

Moving an existing development install to this: run `forge install list`, uninstall the Confluence
installation (`forge uninstall`), then deploy and run the two install commands above. If the Jira
installation refuses the upgrade, uninstall it too and install again.

MCP clients see Ripple's tools only after a site admin turns them on: admin.atlassian.com > Apps >
Sites > your site > Connected apps > Ripple > Details > Tools > *Expose tools to MCP-compatible apps*.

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

Verified in development (16 December 2026): an external MCP client (Claude) listed the change and its
confirmed impact through `rovo:mcp`.

Verified in development (16 December 2026, versions 3.0.0 and 3.1.0):

- One installation serves Jira and Confluence, and Rovo lists one Ripple agent in each
- The sample data button flags its two dependent issues, leaves its third alone, and does not flag
  other open issues that match the same wording
- *Confirm and comment* from the Jira panel on a sample issue

Verified in development (16 December 2026, versions 4.5.0 to 4.8.0):

- The sample data button makes four issues, links the fourth as blocked by the first, and flags only the first two
- *Show blast radius* on the Confluence page and in the Jira panel shows the blocked issue and the decision page's author
- The Ripple Rovo agent answers what else a change hits and who to tell
- *Confirm and comment* and *Not affected* still work

Verified in development (17 December 2026, versions 5.0.0 to 5.2.0), against a Bitbucket repository connected to Jira:

- *How far it got* reads **No code linked yet** for a flagged issue with no pull request, **In an open pull request**
  for one with an open pull request, and **Already merged** once its pull request is merged
- The Ripple Rovo agent gives the same answer, with a link to the pull request
- Sample data, detection, *Confirm and comment* and *Not affected* still work

Not yet verified: deployments and goals with real data (deployments are covered by unit tests), `rovo:mcp` after
the Teamwork Graph scopes were added, and behaviour for a second user with restricted access.

## Production

1. `npm test` (61 tests) and `forge lint -e production`.
2. Read the note on the `compatibility` block above: the first production deploy makes it permanent.
3. `forge deploy -e production`
4. Choose a site that does not have the development app installed. Both environments use the same
   `ripple` issue property and both listen for page edits, so side by side they overwrite each other's
   impacts, and the development app does not know which pages are production samples. To reuse the
   development site, uninstall the development app and delete its test pages and issues first.
5. `forge install -e production -s <site> -p Jira`, then `forge install -e production -s <site> -p Confluence`.
6. `forge install list` should show one production installation connected to both.
7. Smoke test: **Try with sample data**, **Change the decision**, then *Confirm and comment* on a flagged issue.

## Known limits

- Only native decision items are tracked.
- The sample data button needs permission to create pages in the space and issues in the project
  you pick. It adds four issues and one page, which you delete yourself afterwards.
- Teamwork Graph is a Preview API. The blast radius names any source it could not read instead of showing it
  as empty. It lists up to 25 items per source, and linked work does not say which way the link points.
- The graph often rate limits calls from an app's backend, which is what the Rovo agent and MCP use. Those calls
  retry. Linked work and pull requests fall back to the Jira API (which cannot tell a merged pull request from a
  declined one, so it says "closed"), and the other sources can come back as "could not be checked".
- Matching is English-only and word-based, so it can miss rephrased work.
- A search considers at most 300 candidate issues per changed decision.
- The overview lists at most 100 affected issues, and each issue keeps its latest 10 impacts.
- Giving a verdict needs permission to edit the issue.
- Anyone who can view an issue can read its `ripple` property through the Jira API, including which
  topic words matched. It does not contain the decision text.
