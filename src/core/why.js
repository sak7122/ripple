/** What "Why Ripple flagged it" shows, worked out from the evidence and the code snippets. */

const LANGUAGES = {
  js: 'javascript', mjs: 'javascript', cjs: 'javascript', jsx: 'javascript', ts: 'typescript', tsx: 'typescript',
  py: 'python', go: 'go', java: 'java', kt: 'kotlin', rb: 'ruby', rs: 'rust', cs: 'csharp', php: 'php',
  tf: 'hcl', yml: 'yaml', yaml: 'yaml', json: 'json', sql: 'sql', sh: 'bash', html: 'html', css: 'css',
};

export function languageOf(path) {
  const name = String(path).split('/').at(-1);
  const dot = name.lastIndexOf('.');
  return (dot > 0 && LANGUAGES[name.slice(dot + 1).toLowerCase()]) || 'text';
}

const RULES = [
  [/^Code: /, 'In the code', (rest) => rest],
  [/^Still says /, 'In the ticket', (_, line) => line],
  [/^Links to the decision page$/, 'Linked', () => 'The ticket links to the decision page'],
  [/^Same topic: /, 'Same topic', (rest) => rest],
  [/^Already mentions the new wording: /, 'Careful', (rest) => `The ticket already mentions the new wording: ${rest}`],
];

/** The evidence lines Ripple wrote, each given a label a person can scan. */
export function evidenceRows(evidence = []) {
  return evidence.map((line) => {
    for (const [pattern, label, text] of RULES) {
      if (pattern.test(line)) return { label, text: text(line.replace(pattern, ''), line) };
    }
    return { label: 'Also', text: line };
  });
}

/** "2-3,5" for the lines (counted from 1 within the block) that are in `flag`. */
function ranges(flag) {
  const parts = [];
  for (let i = 0; i < flag.length; i++) {
    if (!flag[i]) continue;
    let end = i;
    while (flag[end + 1]) end += 1;
    parts.push(end === i ? `${i + 1}` : `${i + 1}-${end + 1}`);
    i = end;
  }
  return parts.join(',');
}

const HOST_NAMES = { bitbucket: 'Bitbucket', github: 'GitHub' };
const hostName = (snippet) => HOST_NAMES[snippet.host] ?? 'the code host';

/**
 * One snippet as the code block shows it. The block counts its lines from 1, so the real line
 * numbers go in the title and the highlight is worked out within the block.
 */
export function snippetView(snippet) {
  if (snippet.unavailable) {
    return {
      title: snippet.path,
      url: snippet.url,
      linkLabel: `Open in ${hostName(snippet)}`,
      note: `Ripple could not read this file from ${hostName(snippet)} just now.`,
    };
  }
  const { lines } = snippet;
  const matches = lines.map((l) => l.match);
  const flagged = matches.some(Boolean) ? matches : lines.map((l) => l.changed);
  const first = lines[0].n;
  const last = lines.at(-1).n;
  return {
    title: `${snippet.path}, ${first === last ? `line ${first}` : `lines ${first} to ${last}`}`,
    text: lines.map((l) => l.text).join('\n'),
    highlight: ranges(flagged),
    language: languageOf(snippet.path),
    url: snippet.url,
    linkLabel: `Open in ${hostName(snippet)}`,
    note: snippet.bundled ? `${hostName(snippet)} could not be reached, so this is the copy that ships with Ripple.` : undefined,
  };
}
