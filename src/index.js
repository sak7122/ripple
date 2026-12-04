import Resolver from '@forge/resolver';
import { atlassian } from './atlassian.js';
import { createService } from './service.js';
import { store } from './store.js';

const service = createService({ api: atlassian, store });
const resolver = new Resolver();

// The issue key comes from Forge's context, never from the browser's payload.
const contextIssue = (req) => req.context.extension?.issue?.key;

resolver.define('listChanges', (req) => service.listForViewer({ issueKey: contextIssue(req) }));
resolver.define('decide', (req) => service.decide(req.payload));

export const handler = resolver.getDefinitions();

export async function onPageUpdated(event) {
  if (event.content?.type !== 'page') return;
  const changes = await service.analyzePage(String(event.content.id));
  console.log(`Page ${event.content.id}: ${changes.length} decision change(s) recorded`);
}

// Spelled out, because the agent has misread the year in a bare timestamp.
const spokenDate = (iso) =>
  new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });

// Rovo and MCP callers get the same permission-filtered view as the UI.
const summarize = (changes) =>
  changes.slice(0, 10).map((c) => ({
    page: c.pageTitle,
    pageUrl: c.pageUrl,
    kind: c.kind,
    before: c.before,
    after: c.after,
    detectedOn: spokenDate(c.detectedAt),
    affectedIssues: c.impacts
      .filter((i) => i.status !== 'dismissed')
      .slice(0, 15)
      .map(({ key, summary, level, status, evidence }) => ({ key, summary, level, review: status, evidence })),
  }));

export async function listImpactsAction(payload) {
  const issueKey = payload.issueKey?.trim().toUpperCase() || undefined;
  const pageId = payload.pageId?.trim() || undefined;
  return { changes: summarize(await service.listForViewer({ issueKey, pageId })) };
}

export async function analyzePageAction(payload) {
  const pageId = String(payload.pageId ?? '').trim();
  if (!/^\d+$/.test(pageId)) return { error: 'pageId must be the numeric Confluence page ID' };
  if (!(await atlassian.userPage(pageId))) return { error: 'Page not found' };
  await service.analyzePage(pageId);
  return { changes: summarize(await service.listForViewer({ pageId })) };
}
