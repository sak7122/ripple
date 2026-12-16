#!/usr/bin/env node
/**
 * Tells Ripple what code a branch or deployment touches. No dependencies.
 *
 *   node ripple-report.mjs              report to RIPPLE_URL using RIPPLE_TOKEN
 *   node ripple-report.mjs --dry-run    print the report and send nothing
 *
 * Options: --base <ref>  compare against this ref (default origin/main)
 *          --stage <review|merged|deployed|live>  --environment <name>
 *
 * Needs a ripple.json at the repository root describing its components.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const MAX_FILES = 400;
const MAX_WORDS_PER_FILE = 150;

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
      current = { path: next === '/dev/null' ? previous : next, words: new Set() };
      files.push(current);
    } else if (line.startsWith('@@')) {
      inHunk = true;
      // Git ends the hunk header with the line that opens the enclosing function.
      if (current) add(current, line.replace(/^@@.*?@@/, ''));
    } else if (inHunk && current && /^[+-]/.test(line)) {
      add(current, line.slice(1));
    }
  }
  return files.slice(0, MAX_FILES).map(({ path, words }) => ({ path, words: [...words] }));
}

export function buildReport({ diff, branch, messages, map, stage, environment = '', repo }) {
  const issues = [...new Set(`${branch}\n${messages}`.match(/\b[A-Z][A-Z0-9]+-\d+\b/g) ?? [])].slice(0, 20);
  return { issues, repo, ref: branch, stage, environment, map, files: filesIn(diff) };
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
  const branch = env.BITBUCKET_BRANCH || git('branch', '--show-current').trim();
  const base = option('base') ?? (['main', 'master'].includes(branch) ? 'HEAD~1' : 'origin/main');
  const where = stageFor({ ...env, BITBUCKET_BRANCH: branch });
  const report = buildReport({
    diff: git('diff', '--no-color', '--no-ext-diff', '--unified=0', `${base}...HEAD`),
    branch,
    messages: git('log', '--format=%B', `${base}..HEAD`),
    map: JSON.parse(readFileSync('ripple.json', 'utf8')),
    stage: option('stage') ?? where.stage,
    environment: option('environment') ?? where.environment,
    repo: env.BITBUCKET_REPO_SLUG ?? '',
  });

  if (argv.includes('--dry-run')) return console.log(JSON.stringify(report, null, 2));
  if (!report.issues.length) return console.log('Ripple: no Jira issue key in the branch or commits. Nothing to report.');
  if (!env.RIPPLE_URL || !env.RIPPLE_TOKEN) return console.log('Ripple: RIPPLE_URL or RIPPLE_TOKEN is not set. Nothing sent.');

  const response = await fetch(env.RIPPLE_URL, {
    method: 'POST',
    headers: { Authorization: `Bearer ${env.RIPPLE_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(report),
  });
  console.log(`Ripple: ${report.files.length} file(s) for ${report.issues.join(', ')}. HTTP ${response.status}`);
}

// Reporting must never break the build it runs in.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2), process.env).catch((error) => console.log(`Ripple: could not report. ${error.message}`));
}
