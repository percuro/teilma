/**
 * A note as text with its web addresses found, so they can be shown as links. Only http and
 * https count; everything else stays text, and nothing of the note is ever read as markup.
 */
export type NotePart = { text: string } | { href: string; text: string };

const ADDRESS = /https?:\/\/[^\s<>"']+/g;
/** Punctuation that ends a sentence rather than an address: "see https://example.org/a." */
const TRAILING = /[.,;:!?)\]}'"»“]+$/;

export function noteParts(note: string): NotePart[] {
  const parts: NotePart[] = [];
  let at = 0;
  for (const match of note.matchAll(ADDRESS)) {
    const start = match.index;
    let address = match[0].replace(TRAILING, '');
    // A closing bracket belongs to the address when it has an opening one: …/Besen_(Werkzeug)
    const rest = match[0].slice(address.length);
    if (rest.startsWith(')') && address.split('(').length > address.split(')').length) address += ')';
    let href: string;
    try {
      const url = new URL(address);
      if (url.protocol !== 'http:' && url.protocol !== 'https:') continue;
      href = url.href;
    } catch {
      continue;
    }
    if (start > at) parts.push({ text: note.slice(at, start) });
    parts.push({ href, text: address });
    at = start + address.length;
  }
  if (at < note.length) parts.push({ text: note.slice(at) });
  return parts;
}
