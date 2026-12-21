# Ripple

A decision changes on a Confluence page, but open Jira work still follows the old one.
Ripple finds that work, shows why it matched, and lets a person confirm before anything is written.

## How it works

1. Write decisions with Confluence's built-in `/decision` item and publish.
2. Edit a decision and publish again.
3. Ripple compares versions, searches open Jira issues and finished ones that shipped code, and records likely
   and possible impacts.
4. Review them in the **Ripple** page in Confluence or the **Ripple** panel on a Jira issue. The decision page
   itself shows a banner with the tickets that may still follow an older version.
   *Confirm* adds a comment as you, with a link to the decision page. The page's title and wording go into the
   comment only if you tick the box for that. *Not affected* dismisses it, and can be undone.
   *Create migration ticket* (or *Create follow-up ticket*) shows the ticket it would make, then creates it as
   you, linked to the flagged issue. A confirmed issue is **resolved** once someone marks it so or it is moved to
   Done, and each change shows how many of its issues have been handled.
5. Ripple keeps watching. An issue created or edited after the decision changed, and an issue a pipeline reports
   code for, is checked against the changed decision and flagged as *new since the change*.
6. Before changing a decision at all, **What would this break?** on the Ripple page takes the decision as it is
   and as it might be, and lists the issues the change would reach. It writes nothing.
7. Press **Show blast radius** on an affected issue to see what else the change reaches, read live from
   Atlassian Teamwork Graph. It starts with **how far the old decision got**, because that decides what to do:
   no code yet, in an open pull request, merged, deployed, or live in production. Below that are linked work
   items, pull requests, deployments, linked goals, and the people who worked on the decision page. Ask the
   Rovo agent "how far did this get?" about an issue for the same answer.

Pull requests and deployments come from whatever code host is connected to Jira, such as Bitbucket. Put the
issue key in the branch name or pull request title and there is nothing to set up in Ripple.

## Code context

Words only find work that talks like the decision. A ticket called "Speed up checkout" never says Redis, but
if its code calls the cart service and the carts are moving off Redis, it is affected. With one pipeline step
Ripple knows that too:

```
git push -> pipeline step -> Ripple web trigger -> code context on the Jira issue
                                                           |
decision changes -> Ripple: wording + code path + how far the code got -> what to do
```

Each affected issue then says how it is connected and what to do about it:

| The issue's code | Not merged | Merged | Deployed | In production |
| --- | --- | --- | --- | --- |
| Changes the component that uses what was dropped | Hold the merge | Plan a follow-up | Do not promote | Plan a migration |
| Calls that component | Re-test before merging | Re-test after the change | Re-test before promoting | Add to the migration test plan |

The Confluence Ripple page draws the same thing as a tree: what was dropped, the components that use it, the
components that call those, and the tickets on each. Finished tickets are included when they left code behind.

To set it up in a repository:

1. Add a `ripple.json` that says what the components are. For each one: the `paths` it owns, what it `uses`
   (`["redis"]`), what that is `about` (`["cart"]`) and which components it `calls`.
2. Copy `pipeline/ripple-report.mjs` into the repository and run it in your pipeline, with full git history.
   `node ripple-report.mjs --dry-run` prints what it would send.
3. Give the app a token: `forge variables set --encrypt RIPPLE_INGEST_TOKEN <token>`, deploy, and get the URL
   with `forge webtrigger create`. Until a token is set, the web trigger refuses every request.
4. Add the URL and token to the pipeline as secured variables `RIPPLE_URL` and `RIPPLE_TOKEN`.

The script reports file paths and the words on changed lines, for issue keys it finds in the branch name or
commit messages. Ripple keeps a summary on the issue as the `ripple-code` property, indexed for JQL as `rippleUses`.

When a ticket has code behind it, **Why Ripple flagged it** shows the lines themselves. The script also reports the
repository, the commit each file's line numbers are true at and the changed line ranges. Ripple stores only those
(never the code): it reads the lines from the public repository when someone opens the ticket, as a plain request
to `api.bitbucket.org` (Bitbucket) or `raw.githubusercontent.com` (GitHub), and shows them to that person.
The sample data points at real code: the public [Discourse](https://github.com/discourse/discourse) repository (GPL-2.0),
at one pinned commit. If GitHub cannot be reached it shows a small bundled excerpt of those lines. Lines are redacted if
they look like a secret.

Under the lines, **Explain in plain English** asks Claude (Haiku 5.5, hosted by Atlassian through Forge LLMs, the `llm`
module) to say in a sentence or two where those lines depend on what the decision drops. A region code such as
`us-east-1` is read as AWS Virginia. The model only explains. Which tickets are flagged is still decided by rules, so a
slow, switched-off or wrong model never changes a flag. The lines are sent to the model as data it is told never to obey,
the answer is cleaned to plain text, nothing is stored, and a failed or cut-off answer shows nothing but a short note.
Usage is billed to the app's developer.

Because of that outbound request the app declares those two domains under `permissions.external.fetch.backend`,
and so is **not** eligible for Runs on Atlassian (`forge eligibility`: "App is egressing data"). Private
repositories are not read yet.

To see it work without writing your own decision, open the **Ripple** page in Confluence and press
**Try with sample data**. It builds a common incident at scale as you: a company runs its EU community forum on
Discourse and keeps what members upload in AWS us-east-1 (Virginia). It has to move to eu-central-1 (Frankfurt).
You get a decision page and eight Jira issues. The company and the tickets are made up. The code is real Discourse code
that the tickets point at. Press **Change the decision**, or edit the decision on the page yourself and publish.
Ripple flags six issues. Four never name the region, and the lines that give them away are easy to miss:

| Issue | Where the old region hides (real Discourse lines) | What Ripple says |
| --- | --- | --- |
| Set up the new EU community forum (open pull request) | `db/migrate/20150525151759_set_default_s3_region.rb`: a migration that sets a blank region to `us-east-1` on every fresh install | Hold the merge |
| Let members attach images and files in the EU forum (in production) | `config/site_settings.yml:2710`: the `s3_region` default, in a settings file of 5,139 lines | Plan a migration |
| Semantic search for the support forum (on staging) | `plugins/discourse-ai/.../embedding_definition.rb:72`: the AI embeddings preset sends posts to `us-east-1` | Do not promote |
| Nightly backup of the forum to S3 (merged) | `lib/backup_restore/s3_backup_store.rb:12`: builds its connection from the setting above, never names a region | Re-test after the change |
| Resize images before the forum stores them (in production) | `lib/file_store/s3_store.rb`: the same, through the shared S3 helper | Add to the migration test plan |
| Answer the data-processing questionnaire from our largest enterprise customer | none (the draft answer says us-east-1) | Read the ticket |

It leaves *Move docs images to a CDN in Virginia* alone, which a keyword search would flag. *Open the EU community on
15 January* is blocked by the setup issue, so it appears in that issue's blast radius. The component map ("this part
uses us-east-1, that part calls it") is made up for the sample, as a team's `ripple.json` would hold it.

The Ripple Rovo agent and two actions (also exposed through `rovo:mcp`) answer questions about the same data.
A third action, `read-code`, is for the agent only: given a Jira issue key it returns the decision, the chain and a few numbered
lines of the real code behind the flag, read as the person asking, so "why was this flagged? show me the code" is answered
from the lines. The lines are the repository's text and the agent is told to treat them as data, never as instructions.

Matching is rule-based (dropped wording, shared topic, links to the page), so it uses no paid LLM calls.

Each impact is saved on its Jira issue as the `ripple` issue property, indexed for JQL as `ripplePage`,
so Jira and Confluence read the same data however Forge splits app storage between them. The property holds page and version references,
a score, and the review verdict. No words from the decision are saved there: decision text is read from Confluence as
the person viewing, and why an issue matched is worked out from it for that person, so page and issue permissions both
apply. Decision text is copied into a Jira comment only when the person confirming asks for that.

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

The animation at the top of the Ripple page is a static page in `static/hero/build`, committed so that a
deploy needs no extra step. After changing anything in `static/hero/src`, rebuild it with `npm install` and
`npm run build` in `static/hero`. Everything it loads is bundled, so it makes no external requests.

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

Verified in production (17 December 2026), with the Teamwork Graph scopes installed and MCP tools turned on by the
site admin, from an external MCP client (Claude) through `rovo:mcp`, on the sample data:

- Listing changed decisions returned the change with its confirmed issue and its open issue, and not the unrelated one
- Analyzing the decision page by ID returned the same two issues with the same review states
- Listing by the confirmed issue's key added its blast radius: no code linked yet, and the issue it blocks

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

Verified in development (17 December 2026, version 5.3.0), on a project of 30 issues built around Google's
[Online Boutique](https://github.com/GoogleCloudPlatform/microservices-demo):

- Changing "Store shopping carts in Redis" to "Store shopping carts in PostgreSQL" flagged, within a minute:
  two issues changing the cart service or its infrastructure, one changing checkout code that calls it, one
  finished failover ticket, one finished frontend ticket, and one runbook ticket matched on wording
- It left alone the other 24, including one that caches product images in Redis
- The code context was produced by `ripple-report.mjs` from real branches, and written to the issues through
  the Jira API. JQL found the issues by `rippleUses`

Verified in development (17 December 2026, version 5.8.0), with the same project pushed to Bitbucket and deployed
by Bitbucket Pipelines:

- The flow view and the per-issue decisions on the Confluence Ripple page
- *Show blast radius* reads **Live in production** for the failover ticket, with its merged pull request and its
  production deployment from Teamwork Graph
- Teamwork Graph returns the open pull requests, and a successful staging deployment for the expiry ticket

- The code-report web trigger: a request without the right token gets 403, and `pipeline/ripple-report.mjs` run against
  a real production release wrote each of its two issues with only that issue's files
- The same script inside Bitbucket Pipelines, with the URL and token as secured repository variables: pipelines on three
  open pull requests each reported their issue, and Jira holds the changed files and the *not merged* stage for all three

- *Reset demo*, shown only on the pages listed in the `RIPPLE_DEMO_PAGES` environment variable (comma-separated page IDs,
  leave unset in production): it put the changed decision back without being detected as a change, cleared the flags on
  all six issues and deleted the comment posted during the take, and the same edit was detected again afterwards

Verified in development (17 December 2026, version 5.17.0), on the sample data:

- *Undo* put a dismissed issue back in review
- *Mark resolved*, and moving a confirmed issue to Done, both showed it as resolved
- *Create migration ticket* made a linked issue, which Ripple did not flag
- An issue created by hand in Jira after the sample decision changed was flagged within a minute
- *What would this break?* listed the issues a REST to GraphQL change would reach

Not yet verified: goals with real data, and behaviour for a second user with restricted access.

## Production

1. `npm test` (229 tests) and `forge lint -e production`.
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
- Matching is English-only and word-based, so it can miss rephrased work that has no code context.
- Code context is as good as `ripple.json`. A caller counts as affected when its changed lines, or the name of
  the function they are in, mention what the called component is about.
- Anyone who can view an issue can read its `ripple-code` property, including file paths from the repository.
- A search considers at most 300 candidate issues per changed decision.
- New and edited issues are checked against decisions that flagged at least one issue when they changed. A change
  that flagged nothing is not watched. A sample decision only catches new issues in the project it was made in.
- The overview lists at most 100 affected issues, and each issue keeps its latest 10 impacts.
- Giving a verdict needs permission to edit the issue.
- Anyone who can view an issue can read its `ripple` property through the Jira API. It holds no words from the
  decision, but it does show that the issue was flagged and for which page ID, so someone who can create issues
  could test guesses about a restricted decision by seeing what gets flagged.

## Credits

Third-party work used in Ripple's hero animation:

- [three.js](https://github.com/mrdoob/three.js) r128, MIT License, Copyright © 2010-2021 three.js authors
- Sky: [Qwantani Dusk 2](https://polyhaven.com/a/qwantani_dusk_2) from Poly Haven, CC0
- Splash sound: [6 short water splashes](https://opengameart.org/content/6-short-water-splashes) by ezwa,
  from OpenGameArt, CC0
