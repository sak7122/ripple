/**
 * The lines of code behind a flag. A pipeline reports where the work changed a file
 * (host, repository, path, line range, and the commit those line numbers are true at).
 * The host is Bitbucket or GitHub, and the repository must be public.
 * Ripple never stores the code: it reads the lines from the code host when someone opens
 * the ticket, and keeps nothing.
 */

const HOSTS = ['bitbucket', 'github'];
const REPO = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}\/[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/;
const COMMIT = /^[0-9a-f]{40}$/;
const PATH = /^[A-Za-z0-9_.@+/-]{1,200}$/;

const MAX_FILES = 2;
const MAX_FILE_CHARS = 300_000;
const CONTEXT = 2;
const MAX_CHANGED = 10;
const MAX_LINE = 160;

const SECRET = [
  /AKIA[0-9A-Z]{16}/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /(secret|token|passw(or)?d|api[_-]?key)\s*[:=]\s*['"`][^'"`]{8,}['"`]/i,
  /xox[baprs]-[A-Za-z0-9-]{10,}/,
  /gh[pousr]_[A-Za-z0-9]{20,}/,
];

export const validSource = (source) => HOSTS.includes(source?.host) && REPO.test(source.repo ?? '');

export function validSpot(spot) {
  const path = spot?.path;
  if (typeof path !== 'string' || !PATH.test(path) || path.startsWith('/')) return false;
  if (path.split('/').some((part) => part === '' || part === '..')) return false;
  if (!COMMIT.test(spot.commit ?? '')) return false;
  const { from, to } = spot;
  return Number.isInteger(from) && Number.isInteger(to) && from >= 1 && to >= from && to <= 1_000_000;
}

const encoded = (path) => path.split('/').map(encodeURIComponent).join('/');

/** Where the file's text is read from, or null for anything that is not a plain file in a public repository. */
export function apiUrl(source, path, commit) {
  if (!validSource(source) || !validSpot({ path, from: 1, to: 1, commit })) return null;
  if (source.host === 'github') return `https://raw.githubusercontent.com/${source.repo}/${commit}/${encoded(path)}`;
  return `https://api.bitbucket.org/2.0/repositories/${source.repo}/src/${commit}/${encoded(path)}`;
}

/** The same lines, on the page a person can click through to. */
export function webUrl(source, path, commit, line) {
  if (!validSource(source) || !validSpot({ path, from: 1, to: 1, commit })) return null;
  if (source.host === 'github') return `https://github.com/${source.repo}/blob/${commit}/${encoded(path)}#L${line}`;
  return `https://bitbucket.org/${source.repo}/src/${commit}/${encoded(path)}#lines-${line}`;
}

/** One line of code, with anything that looks like a secret taken out and long lines cut. */
export function scrub(line) {
  if (SECRET.some((pattern) => pattern.test(line))) return '… line hidden: looks like a secret …';
  return line.length > MAX_LINE ? `${line.slice(0, MAX_LINE)}…` : line;
}

/**
 * The changed lines of a file with two lines of context either side, numbered as in the
 * file. A range longer than ten lines is cut around its first line that mentions a focus word.
 */
export function linesAround(text, spot, focus = []) {
  const all = String(text).split('\n').map((line) => line.replace(/\r$/, ''));
  const words = focus.map((word) => String(word).toLowerCase()).filter(Boolean);
  const mentions = (n) => words.some((word) => all[n - 1].toLowerCase().includes(word));

  const last = Math.min(spot.to, all.length);
  if (spot.from > last) return { from: spot.from, to: spot.from, lines: [] };
  let start = spot.from;
  let end = last;
  if (end - start + 1 > MAX_CHANGED) {
    let first = start;
    for (let n = start; n <= end; n++) {
      if (mentions(n)) {
        first = n;
        break;
      }
    }
    start = Math.max(spot.from, first - CONTEXT);
    end = Math.min(last, start + MAX_CHANGED - 1);
  }
  const from = Math.max(1, start - CONTEXT);
  const to = Math.min(all.length, end + CONTEXT);
  const lines = [];
  for (let n = from; n <= to; n++) {
    lines.push({ n, text: scrub(all[n - 1]), changed: n >= spot.from && n <= spot.to, match: mentions(n) });
  }
  return { from, to, lines };
}

/**
 * Snippets for the files a ticket's work changed, at most two, read with `load(url)`.
 * A file that cannot be read comes back marked, never as an error.
 */
export async function snippetsFor({ source, spots, focus = [], load }) {
  if (!validSource(source)) return [];
  // One file at one commit is read once, however many ranges it has.
  const byFile = new Map();
  for (const spot of spots ?? []) {
    if (!validSpot(spot)) continue;
    const id = `${spot.path}@${spot.commit}`;
    byFile.set(id, [...(byFile.get(id) ?? []), spot]);
  }
  const out = [];
  for (const fileSpots of [...byFile.values()].slice(0, MAX_FILES)) {
    const { path, commit } = fileSpots[0];
    try {
      const text = String(await load(apiUrl(source, path, commit))).slice(0, MAX_FILE_CHARS);
      const shown = fileSpots.map((spot) => linesAround(text, spot, focus));
      const hits = (shot) => shot.lines.filter((l) => l.match).length;
      const best = shown.reduce((top, next) => (hits(next) > hits(top) ? next : top));
      out.push({ path, commit, host: source.host, url: webUrl(source, path, commit, best.from), from: best.from, to: best.to, lines: best.lines });
    } catch {
      out.push({ path, commit, host: source.host, url: webUrl(source, path, commit, fileSpots[0].from), unavailable: true });
    }
  }
  return out;
}
