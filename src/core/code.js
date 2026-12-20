import { changedTerms } from './decisions.js';
import { validSource, validSpot } from './snippet.js';
import { terms } from './text.js';

/**
 * Code context: which parts of the system the work on a Jira issue touched.
 *
 * A pipeline step reports the changed files, the words on the changed lines and
 * the repository's architecture map (ripple.json). That is boiled down to the
 * components touched, what each one uses and what it calls, and kept on the issue.
 */

export const STAGE_ORDER = ['review', 'merged', 'deployed', 'live'];

/** The repository name on code context that the sample data made up. */
export const SAMPLE_REPO = 'Ripple sample data';

// An issue property holds 32 KB.
const MAX_COMPONENTS = 8;
const MAX_FILES = 15;
const MAX_WORDS = 100;
const MAX_TEXT = 120;
const MAX_SPOTS = 6;

const list = (value) => (Array.isArray(value) ? value : []);
const clip = (value) => String(value).slice(0, MAX_TEXT);
const keysOf = (words) => [...terms(list(words).join(' ')).keys()];
const union = (a, b, max) => [...new Set([...a, ...b])].slice(0, max);

// Where lines changed, not what they say: a path and a line range, read back from the code host on demand.
// Each range is true at the commit that changed it, so it carries that commit. Newest first.
const spotKey = (s) => `${s.path}:${s.from}-${s.to}@${s.commit}`;
const joinSpots = (fresh = [], old = []) => {
  const seen = new Map([...fresh, ...old].map((spot) => [spotKey(spot), spot]));
  return [...seen.values()].slice(0, MAX_SPOTS);
};
const spotsOf = (path, ranges, commit) =>
  list(ranges).map((range) => ({ path, from: range?.[0], to: range?.[1], commit })).filter(validSpot);
const usedBy = (touches) =>
  [...new Set(touches.flatMap((t) => [...t.uses, ...t.calls.flatMap((call) => call.uses)]))];

export function contextFromReport(report) {
  if (!Array.isArray(report?.files)) throw new Error('Malformed report');
  if (!STAGE_ORDER.includes(report.stage)) throw new Error('Unknown stage');
  const components = report.map?.components;
  if (!components || typeof components !== 'object') throw new Error('Malformed map');

  const source = validSource(report.source) ? { host: report.source.host, repo: report.source.repo } : undefined;
  const describe = (name) => ({
    name: clip(name),
    uses: list(components[name].uses).map((u) => clip(u).toLowerCase()),
    about: keysOf(components[name].about),
  });
  const touches = new Map();
  for (const file of report.files) {
    const path = String(file?.path ?? '');
    const name = Object.keys(components).find((n) => list(components[n].paths).some((p) => path.startsWith(p)));
    if (!name) continue;
    if (!touches.has(name)) {
      if (touches.size === MAX_COMPONENTS) continue;
      const calls = list(components[name].calls).filter((c) => components[c]).slice(0, MAX_COMPONENTS);
      touches.set(name, { ...describe(name), calls: calls.map(describe), files: [], words: [] });
    }
    const touch = touches.get(name);
    touch.files = union(touch.files, [clip(path)], MAX_FILES);
    touch.words = union(touch.words, keysOf(file.words).map(clip), MAX_WORDS);
    if (source) {
      const spots = joinSpots(spotsOf(path, file.ranges, file.commit), touch.spots);
      if (spots.length) touch.spots = spots;
    }
  }

  const found = [...touches.values()];
  return {
    repo: clip(report.repo ?? ''),
    ref: clip(report.ref ?? ''),
    stage: report.stage,
    environment: clip(report.environment ?? ''),
    uses: usedBy(found),
    touches: found,
    ...(source && { source }),
  };
}

/** Adds a newer report to what is already known. Work never moves backwards. */
export function mergeContext(known, fresh) {
  if (!known || (known.repo === SAMPLE_REPO && fresh.repo !== SAMPLE_REPO)) return fresh;
  const touches = new Map(known.touches.map((t) => [t.name, t]));
  for (const touch of fresh.touches) {
    const old = touches.get(touch.name);
    const spots = joinSpots(touch.spots, old?.spots);
    touches.set(touch.name, old
      ? {
        ...touch,
        files: union(old.files, touch.files, MAX_FILES),
        words: union(old.words, touch.words, MAX_WORDS),
        ...(spots.length && { spots }),
      }
      : touch);
  }
  const source = fresh.source ?? known.source;
  const merged = [...touches.values()].slice(0, MAX_COMPONENTS);
  const further = STAGE_ORDER.indexOf(fresh.stage) >= STAGE_ORDER.indexOf(known.stage) ? fresh : known;
  return {
    repo: fresh.repo || known.repo,
    ref: fresh.ref || known.ref,
    stage: further.stage,
    environment: further.environment,
    uses: usedBy(merged),
    touches: merged,
    ...(source && { source }),
  };
}

/**
 * How an issue's code relates to a changed decision. Direct: it changed the
 * component that uses the dropped technology for this purpose. Downstream: it
 * changed something that calls that component, in code about the same thing.
 */
// What a person needs to see the lines: where they are, and the words to look for in them.
const located = (touch, context, focus) =>
  touch.spots?.length && context.source ? { source: context.source, spots: touch.spots, focus } : {};

export function codeLink(change, context) {
  if (!context?.touches?.length) return null;
  const { removed, kept } = changedTerms(change);
  const dropped = new Set(removed.map((t) => t.key));
  const topic = new Set(kept.map((t) => t.key));
  const droppedTech = (component) =>
    component.about.some((word) => topic.has(word)) &&
    component.uses.find((tech) => keysOf([tech]).some((key) => dropped.has(key)));

  for (const touch of context.touches) {
    const tech = droppedTech(touch);
    if (tech) return { kind: 'direct', tech, path: [touch.name, tech], files: touch.files.slice(0, 5), ...located(touch, context, [tech]) };
  }
  for (const touch of context.touches) {
    for (const call of touch.calls) {
      const tech = droppedTech(call);
      if (tech && call.about.some((word) => touch.words.includes(word))) {
        const focus = call.about.filter((word) => touch.words.includes(word));
        return { kind: 'downstream', tech, path: [touch.name, call.name, tech], files: touch.files.slice(0, 5), ...located(touch, context, focus) };
      }
    }
  }
  return null;
}
