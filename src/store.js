import { kvs } from '@forge/kvs';

// Private working state of the analysis. Anything both products need to read
// lives on the Jira issues instead (see service.js).
const decisionKey = (pageId, decisionId) => `decision:${pageId}:${decisionId}`;

export const store = {
  getSnapshot: (pageId) => kvs.get(`page:${pageId}`),
  saveSnapshot: (pageId, snapshot) => kvs.set(`page:${pageId}`, snapshot),
  getImpacted: (pageId, decisionId) => kvs.get(decisionKey(pageId, decisionId)),
  saveImpacted: (pageId, decisionId, keys) => kvs.set(decisionKey(pageId, decisionId), keys),
  // Pages made by the sample data button, so it never edits anything else.
  getSample: (pageId) => kvs.get(`sample:${pageId}`),
  saveSample: (pageId, sample) => kvs.set(`sample:${pageId}`, sample),
};
