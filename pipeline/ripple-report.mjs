#!/usr/bin/env node
/**
 * Tells Ripple what code a branch or deployment touches. No dependencies.
 *
 *   node ripple-report.mjs              report to RIPPLE_URL using RIPPLE_TOKEN
 *   node ripple-report.mjs --dry-run    print the report and send nothing
 *
 * Options: --base <ref>  report commits after this ref. Default: origin/main on a branch,
 *                        the previous commit on main, the previous release on release/<env>/<n>
 *          --head <ref>  report commits up to this ref (default HEAD)
 *          --stage <review|merged|deployed|live>  --environment <name>
 *
 * Sends one report per Jira issue, with only the files from that issue's commits.
 * Needs a ripple.json at the repository root describing its components.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const MAX_FILES = 400;
const MAX_WORDS_PER_FILE = 150;
const MAX_RANGES_PER_FILE = 6;

const wordsIn = (line) =>
  line
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .toLowerCase()
    .match(/[a-z]{3,}/g) ?? [];

function add(file, line) {
  for (const word of wordsIn(line)) {
    if (file.words.size < MAX_WORDS_PER_FILE) file.words.add(word);
  }
}

function filesIn(diff) {
  const files = [];
  let current;
  let previous = '';
  let inHunk = false;
  for (const line of diff.split('\n')) {
    if (line.startsWith('diff --git ')) {
      current = null;
      inHunk = false;
    } else if (!inHunk && line.startsWith('--- ')) {
      previous = line.slice(4).replace(/^a\//, '');
    } else if (!inHunk && line.startsWith('+++ ')) {
      const next = line.slice(4).replace(/^b\//, '');
      current = { path: next === '/dev/null' ? previous : next, words: new Set(), ranges: [] };
      files.push(current);
    } else if (line.startsWith('@@')) {
      inHunk = true;
      // Where the hunk's added lines are in the new file. A pure deletion has none.
      const at = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(line);
      if (current && at) {
        const start = Number(at[1]);
        const count = at[2] === undefined ? 1 : Number(at[2]);
        if (count > 0 && current.ranges.length < MAX_RANGES_PER_FILE) current.ranges.push([start, start + count - 1]);
      }
      // Git ends the hunk header with the line that opens the enclosing function.
      if (current) add(current, line.replace(/^@@.*?@@/, ''));
    } else if (inHunk && current && /^[+-]/.test(line)) {
      add(current, line.slice(1));
    }
  }
  return files.slice(0, MAX_FILES).map(({ path, words, ranges }) => ({ path, words: [...words], ranges }));
}

const keysIn = (text) => [...new Set(text.match(/\b[A-Z][A-Z0-9]+-\d+\b/g) ?? [])];

export function buildReport({ diff, branch, messages, map, stage, environment = '', repo, source, commit }) {
  const issues = keysIn(`${branch}\n${messages}`).slice(0, 20);
  const files = filesIn(diff).map((file) => (commit ? { ...file, commit } : file));
  return { issues, repo, ...(source && { source }), ref: branch, stage, environment, map, files };
}

/** The repository these line numbers can be read back from: Bitbucket's own name for it. */
export function sourceFrom(env) {
  const repo = env.BITBUCKET_REPO_FULL_NAME ?? '';
  return /^[A-Za-z0-9][\w.-]*\/[A-Za-z0-9][\w.-]*$/.test(repo) ? { host: 'bitbucket', repo } : undefined;
}

/** One report per issue, each with only the files its own commits changed. */
export function reportsFor({ commits, branch, map, stage, environment = '', repo, source }) {
  const branchKeys = keysIn(branch);
  const issues = new Map();
  for (const { message, diff, sha } of commits) {
    const named = keysIn(message);
    const parsed = filesIn(diff);
    for (const key of named.length ? named : branchKeys) {
      const files = issues.get(key) ?? new Map();
      issues.set(key, files);
      for (const file of parsed) {
        const old = files.get(file.path);
        const words = [...new Set([...(old?.words ?? []), ...file.words])].slice(0, MAX_WORDS_PER_FILE);
        // Line numbers are true at the commit that changed them, so the latest commit to add
        // lines to a file is the one to read it at. A commit that only deleted keeps the older one.
        const latest = file.ranges.length || !old ? { ranges: file.ranges, ...(sha && { commit: sha }) } : { ranges: old.ranges, commit: old.commit };
        files.set(file.path, { path: file.path, words, ...latest });
      }
    }
  }
  return [...issues].map(([key, files]) => ({
    issues: [key],
    repo,
    ...(source && { source }),
    ref: branch,
    stage,
    environment,
    map,
    files: [...files.values()].slice(0, MAX_FILES),
  }));
}

export function defaultBase(branch) {
  if (['main', 'master'].includes(branch)) return 'HEAD~1';
  const release = /^(release\/.+\/)(\d+)$/.exec(branch);
  if (release && Number(release[2]) > 0) return `origin/${release[1]}${Number(release[2]) - 1}`;
  return 'origin/main';
}

export function stageFor(env) {
  const environment = env.BITBUCKET_DEPLOYMENT_ENVIRONMENT ?? '';
  if (environment) return { stage: /^prod/i.test(environment) ? 'live' : 'deployed', environment };
  if (['main', 'master'].includes(env.BITBUCKET_BRANCH)) return { stage: 'merged', environment: '' };
  return { stage: 'review', environment: '' };
}

async function main(argv, env) {
  const option = (name) => {
    const at = argv.indexOf(`--${name}`);
    return at >= 0 ? argv[at + 1] : undefined;
  };
  const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const head = option('head') ?? 'HEAD';
  const branch = option('head')?.replace(/^origin\//, '') || env.BITBUCKET_BRANCH || git('branch', '--show-current').trim();
  const base = option('base') ?? defaultBase(branch);
  const where = stageFor({ ...env, BITBUCKET_BRANCH: branch });
  const commits = git('rev-list', '--no-merges', '--reverse', `${base}..${head}`)
    .split('\n')
    .filter(Boolean)
    .map((sha) => ({
      sha,
      message: git('log', '-1', '--format=%B', sha),
      diff: git('show', '--format=', '--no-color', '--no-ext-diff', '--unified=0', sha),
    }));
  const reports = reportsFor({
    commits,
    branch,
    map: JSON.parse(git('show', `${head}:ripple.json`)),
    stage: option('stage') ?? where.stage,
    environment: option('environment') ?? where.environment,
    repo: env.BITBUCKET_REPO_SLUG ?? '',
    source: sourceFrom(env),
  });

  if (argv.includes('--dry-run')) return console.log(JSON.stringify(reports, null, 2));
  if (!reports.length) return console.log('Ripple: no commits for a Jira issue here. Nothing to report.');
  if (!env.RIPPLE_URL || !env.RIPPLE_TOKEN) return console.log('Ripple: RIPPLE_URL or RIPPLE_TOKEN is not set. Nothing sent.');

  for (const report of reports) {
    const response = await fetch(env.RIPPLE_URL, {
      method: 'POST',
      headers: { Authorization: `Bearer ${env.RIPPLE_TOKEN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(report),
    });
    console.log(`Ripple: ${report.issues[0]} (${report.environment || report.stage}), ${report.files.length} file(s). HTTP ${response.status}`);
  }
}

// Reporting must never break the build it runs in.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2), process.env).catch((error) => console.log(`Ripple: could not report. ${error.message}`));
}
