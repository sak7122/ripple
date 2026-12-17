import { createHash, timingSafeEqual } from 'node:crypto';
import { contextFromReport, mergeContext } from './code.js';

const ISSUE_KEY = /^[A-Z][A-Z0-9_]*-\d+$/;
const MAX_ISSUES = 20;
const MAX_BODY = 512 * 1024;

const digest = (text) => createHash('sha256').update(text).digest();

function authorised(request, token) {
  // The URL is public, so without a configured token nobody gets in.
  if (!token) return false;
  const header = Object.entries(request.headers ?? {}).find(([name]) => name.toLowerCase() === 'authorization');
  const given = [header?.[1] ?? ''].flat()[0];
  return timingSafeEqual(digest(given), digest(`Bearer ${token}`));
}

function parse(body) {
  if (typeof body !== 'string' || body.length > MAX_BODY) return null;
  try {
    const report = JSON.parse(body);
    const { issues } = report ?? {};
    if (!Array.isArray(issues) || !issues.length || issues.length > MAX_ISSUES) return null;
    if (!issues.every((key) => typeof key === 'string' && ISSUE_KEY.test(key))) return null;
    return { issues: [...new Set(issues)], context: contextFromReport(report) };
  } catch {
    return null;
  }
}

/**
 * Handles a code report from a CI pipeline. Answers with the key of one of the
 * static responses declared in manifest.yml, so nothing can be read out through it.
 */
export function createIngest({ token, api, check = async () => {}, log = console.log }) {
  return async function ingest(request) {
    if (!authorised(request, token)) return { outputKey: 'forbidden' };
    if (request.method !== 'POST') return { outputKey: 'bad' };
    const report = parse(request.body);
    if (!report) return { outputKey: 'bad' };

    let written = 0;
    for (const key of report.issues) {
      const { found, code } = await api.readCode(key);
      if (!found) continue;
      await api.writeCode(key, mergeContext(code, report.context));
      written++;
      // The code may be the first sign that this work follows an old decision.
      try {
        await check(key);
      } catch (error) {
        log(`Could not check ${key} against changed decisions: ${error.message}`);
      }
    }
    log(`Code report: ${written} of ${report.issues.length} issue(s) updated`);
    return { outputKey: 'ok' };
  };
}
