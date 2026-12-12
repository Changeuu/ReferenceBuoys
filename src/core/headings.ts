import { orderedOverlaps } from './ranges';
import type { Reference, Span, Target } from './model';

export interface HeadingReference extends Span {
  kind: 'heading';
  label: string;
  key: string;
  linkpath: string;
  alias?: string;
}
export interface HeadingTarget extends Omit<Target, 'kind'> {
  kind: 'heading';
  level: number;
  /** An outline row identifies one specific occurrence, including duplicate names. */
  exact?: true;
}
export type NavigationTarget = Target | HeadingTarget;
export type PreviewReference = Pick<Reference, 'kind' | 'key' | 'label' | 'noteName'>
  | (Pick<HeadingReference, 'kind' | 'key' | 'label' | 'linkpath'> & { headingFrom?: number });
export const headingKey = (heading: string): string => `heading\u0000${heading}`;

export function parseHeadingLink(raw: string, from = 0): HeadingReference | undefined {
  const match = /^\[\[([^[\]\r\n|]*?)(?:\|([^\]\r\n]*))?\]\]$/.exec(raw);
  if (!match) return;
  const hash = match[1].indexOf('#');
  if (hash < 0) return;
  const linkpath = match[1].slice(0, hash).trim();
  const label = match[1].slice(hash + 1).trim();
  if (!label || label.startsWith('^')) return;
  return { from, to: from + raw.length, kind: 'heading', label, key: headingKey(label), linkpath, alias: match[2] };
}

export function indexHeadingLinks(source: string, excluded: Span[]): HeadingReference[] {
  const result: HeadingReference[] = [];
  const blocked = orderedOverlaps(excluded);
  for (const match of source.matchAll(/\[\[[^[\]\r\n]+\]\]/g)) {
    const from = match.index, to = from + match[0].length;
    let start = from;
    while (start && source[start - 1] === '\\') start--;
    if (source[from - 1] === '!' || (from - start) % 2 || blocked(from, to)) continue;
    const ref = parseHeadingLink(match[0], from);
    if (ref) result.push(ref);
  }
  return result;
}

/** Source offsets come from the live document, including edits not yet in Obsidian's metadata cache. */
export function indexHeadings(source: string, excluded: Span[]): HeadingTarget[] {
  const result: HeadingTarget[] = [];
  const blocked = orderedOverlaps(excluded);
  const lines = source.split('\n');
  let from = 0;
  for (let line = 0; line < lines.length; line++) {
    const text = lines[line].replace(/\r$/, '');
    const atx = /^ {0,3}(#{1,6})(?:[ \t]+(.*)|[ \t]*)$/.exec(text);
    const setext = !atx && text.trim() && !/^\s*(?:>|[-*+]\s|\d+[.)]\s)/.test(text)
      && /^ {0,3}(=+|-+)[ \t]*\r?$/.exec(lines[line + 1] ?? '');
    const label = atx ? (atx[2] ?? '').replace(/[ \t]+#+[ \t]*$/, '').trim() : setext ? text.trim() : '';
    const end = setext ? from + lines[line].length + 1 + lines[line + 1].replace(/\r$/, '').length : from + text.length;
    // Inline code is valid in a heading. Only its opening line position must be outside literals.
    if (label && !blocked(from, from + 1)) {
      result.push({ kind: 'heading', key: headingKey(label), label, heading: label, caption: '',
        from, to: end, focus: { from, to: end }, line,
        level: atx ? atx[1].length : setext && setext[1][0] === '=' ? 1 : 2, markdown: '' });
    }
    from += lines[line].length + 1;
    if (setext) { line++; from += lines[line].length + 1; }
  }
  const open: HeadingTarget[] = [];
  for (const heading of result) {
    while (open.length && open[open.length - 1].level >= heading.level) open.pop()!.to = heading.from;
    heading.to = source.length;
    open.push(heading);
  }
  for (const heading of result) heading.markdown = source.slice(heading.from, heading.to).trimEnd();
  return result;
}
