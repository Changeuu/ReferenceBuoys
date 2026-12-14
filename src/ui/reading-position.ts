import type { Span } from '../core/model';
import { previewSource } from './preview-source';

type Fragment = { text: Text; offset: number; raw: string } | { el: Element; raw?: string };

/** Walk the actual rendered content, regardless of how the renderer wraps its
 * paragraphs. A MathJax tree (including its copy button) is one source token. */
function* fragments(parent: Element): Generator<Fragment> {
  for (const child of parent.childNodes) {
    if (child.nodeType === Node.TEXT_NODE) {
      const text = child as Text;
      for (const match of text.data.matchAll(/[^\r\n]+/g)) {
        const raw = match[0].trim();
        if (raw) yield { text, raw, offset: match.index + match[0].indexOf(raw) };
      }
    } else if (child.nodeType === Node.ELEMENT_NODE) {
      const el = child as Element;
      const binding = previewSource(el);
      if (binding) yield { el, raw: binding.raw };
      else if (el.matches('img, .internal-embed')) yield { el };
      else if (!el.matches('mjx-container, button, script, style, [hidden], .reflo-object-caption')) yield* fragments(el);
    }
  }
}

function* locatedFragments(root: HTMLElement, markdown: string) {
  const media = /!\[\[[^\]\n]+\]\]|!\[[^\]\n]*\]\([^\n)]*\)/g;
  let cursor = 0;
  for (const fragment of fragments(root)) {
    media.lastIndex = cursor;
    const raw = fragment.raw ?? media.exec(markdown)?.[0];
    if (!raw) continue;
    const from = markdown.indexOf(raw, cursor);
    if (from === -1) continue;
    cursor = from + raw.length;
    yield { fragment, from, to: cursor, raw };
  }
}

const distance = (box: DOMRect, y: number) => Math.max(0, box.top - y, y - box.bottom);

/** Long paragraphs often occupy one Markdown line. Locate the visible row
 * using actual text ranges, without moving the selection or guessing from
 * scroll percentages. Only the chosen text fragment needs this search. */
function wrappedRow(range: Range, y: number, span: Span): Span {
  const boxes = Array.from(range.getClientRects());
  if (boxes.length < 2) return span;
  const row = boxes.reduce((best, box) => distance(box, y) < distance(best, y) ? box : best);
  const node = range.startContainer, start = range.startOffset, end = range.endOffset;
  const firstBelow = (edge: number) => {
    let low = start, high = end;
    while (low < high) {
      const mid = (low + high) >>> 1;
      range.setStart(node, mid); range.setEnd(node, mid + 1);
      const box = range.getBoundingClientRect();
      if ((box.top + box.bottom) / 2 < edge) low = mid + 1;
      else high = mid;
    }
    return span.from + low - start;
  };
  const from = firstBelow(row.top), to = firstBelow(row.bottom);
  return from < to ? { from, to } : span;
}

/** Return an offset relative to this page's original Markdown. Match in DOM
 * order so identical passages on a page lead back to their own occurrence. */
export function readingPosition(root: HTMLElement, markdown: string, y: number): Span | undefined {
  const range = root.ownerDocument.createRange();
  let nearest = Infinity;
  let chosen: { span: Span; fragment: Fragment } | undefined;
  for (const { fragment, from, to, raw } of locatedFragments(root, markdown)) {
    let box: DOMRect;
    if ('text' in fragment) {
      range.setStart(fragment.text, fragment.offset);
      range.setEnd(fragment.text, fragment.offset + raw.length);
      box = range.getBoundingClientRect();
    } else box = fragment.el.getBoundingClientRect();
    if (!box.height || !box.width) continue;
    const gap = distance(box, y);
    if (gap < nearest) {
      nearest = gap;
      chosen = { span: { from, to }, fragment };
    }
    if (box.bottom >= y) break;
  }
  if (!chosen) return;
  const { fragment, span } = chosen;
  if ('el' in fragment) return span;
  range.setStart(fragment.text, fragment.offset);
  range.setEnd(fragment.text, fragment.offset + fragment.raw.length);
  return wrappedRow(range, y, span);
}

/** Reverse the same mapping for a margin bookmark in Reading view. Only
 * construct a range when a bookmarked block is first mounted. A range tracks
 * line wrapping and layout changes without retaining the note source. */
export function readingRowAnchor(root: HTMLElement, markdown: string, offset: number): Range | Element | undefined {
  for (const { fragment, from, to, raw } of locatedFragments(root, markdown)) {
    if (to <= offset && to < markdown.length) continue;
    if ('el' in fragment) return fragment.el;
    const range = root.ownerDocument.createRange();
    const at = fragment.offset + Math.max(0, Math.min(raw.length - 1, offset - from));
    range.setStart(fragment.text, at);
    range.setEnd(fragment.text, at + 1);
    return range;
  }
}

/** Validate the same exact characters again against the destination before
 * dispatching a jump. A preview can lag behind an ongoing editor change. */
export interface Passage extends Span { kind: 'passage'; raw: string }
export function passageAt(root: HTMLElement, markdown: string, offset: number, y: number): Passage | undefined {
  const span = readingPosition(root, markdown, y);
  if (span) return { kind: 'passage', from: offset + span.from, to: offset + span.to, raw: markdown.slice(span.from, span.to) };
}
