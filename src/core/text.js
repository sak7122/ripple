const STOP_WORDS = new Set(
  ('a an and are as at be been before but by can could do does for from had has have how if in into is it its ' +
    'may might more most must no not now of on only or other our shall should so some such than that the their ' +
    'them then there these they this those to too up use used uses using very was we were what when where which ' +
    'while who will with without would you your all any also after again each new old via per instead').split(' '),
);

/** Collects the plain text of an Atlassian Document Format node. */
export function adfText(node) {
  if (!node) return '';
  if (node.type === 'text') return node.text ?? '';
  if (node.type === 'hardBreak') return ' ';
  if (node.type === 'mention') return node.attrs?.text ?? '';
  if (node.type === 'status') return node.attrs?.text ?? '';
  const children = node.content ?? [];
  const inline = children.some((child) => child.type === 'text');
  return children
    .map(adfText)
    .join(inline ? '' : ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Collects every URL referenced by links and smart cards in a document. */
export function adfUrls(node, found = []) {
  if (!node) return found;
  if (node.attrs?.url) found.push(node.attrs.url);
  for (const mark of node.marks ?? []) {
    if (mark.attrs?.href) found.push(mark.attrs.href);
  }
  for (const child of node.content ?? []) adfUrls(child, found);
  return found;
}

/** Reduces simple English plurals so "payments" and "payment" compare equal. */
export function stem(word) {
  if (word.length > 4 && word.endsWith('ies')) return `${word.slice(0, -3)}y`;
  if (word.length > 3 && word.endsWith('s') && !/(ss|us|is)$/.test(word)) return word.slice(0, -1);
  return word;
}

/** Returns significant words as a map of stem -> first original spelling. */
export function terms(text) {
  const result = new Map();
  const words = (text ?? '').toLowerCase().match(/[a-z0-9]+(?:[.\-_][a-z0-9]+)*/g) ?? [];
  for (const word of words) {
    // One letter says nothing. One digit can be the whole decision ("retry 3 times").
    if ((word.length < 2 && !/\d/.test(word)) || STOP_WORDS.has(word)) continue;
    const key = stem(word);
    if (!result.has(key)) result.set(key, word);
  }
  return result;
}

/** Short excerpt of `text` around the first occurrence of `word`. */
export function excerpt(text, word, radius = 60) {
  const index = text.toLowerCase().indexOf(word.toLowerCase());
  if (index < 0) return '';
  const start = Math.max(0, index - radius);
  const end = Math.min(text.length, index + word.length + radius);
  return `${start > 0 ? '…' : ''}${text.slice(start, end).trim()}${end < text.length ? '…' : ''}`;
}
