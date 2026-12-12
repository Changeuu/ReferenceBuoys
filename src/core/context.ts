import { displayReference, type DocumentIndex, type Reference, type Span } from './model';

interface Block extends Span { hidden: boolean }
interface ContextIndex { blocks: Block[]; atomic: Span[] }
interface Line extends Span { text: string }
const indexes = new WeakMap<DocumentIndex, ContextIndex>();
const PAGE_BLOCKS = 5, PAGE_CHARACTERS = 2400;

/** Fetch one adjacent page. Edges are source offsets, so callers can trim old
 * pages and later reload them without repeating content or the original target. */
export function contextPage(index: DocumentIndex, edge: number, direction: 'before' | 'after'): Span | undefined {
  if (!Number.isFinite(edge)) return;
  const { blocks, atomic } = contextIndex(index);
  let boundary = Math.max(0, Math.min(index.source.length, Math.trunc(edge)));
  const forward = direction === 'after';
  // A caller may begin inside a paragraph, but a sliced delimiter block cannot
  // be rendered independently. Skip only that incomplete math/code fragment.
  const fragment = containing(atomic, boundary);
  if (fragment && boundary > fragment.from) boundary = forward ? fragment.to : fragment.from;
  let at = forward ? firstEndingAfter(blocks, boundary) : firstStartingAtOrAfter(blocks, boundary) - 1;
  let page: Span | undefined, count = 0;
  for (; at >= 0 && at < blocks.length; at += forward ? 1 : -1) {
    const block = blocks[at];
    if (block.hidden) {
      if (page) break;
      boundary = forward ? block.to : block.from;
      continue;
    }
    const next = forward ? { from: boundary, to: block.to } : { from: block.from, to: boundary };
    if (next.to <= next.from) continue;
    if (page && next.to - next.from > PAGE_CHARACTERS) break;
    page = next;
    if (++count === PAGE_BLOCKS) break;
  }
  return page;
}

/** Context is reading material: show numbered references as text rather than
 * creating another hover window. The parser already excludes literal examples. */
export function contextMarkdown(index: DocumentIndex, span: Span,
  replace?: (ref: Reference, label: string) => string, references = index.references): string {
  const from = Math.max(0, Math.min(index.source.length, span.from));
  const to = Math.max(from, Math.min(index.source.length, span.to));
  let cursor = from, result = '';
  for (let at = firstEndingAfter(references, from); at < references.length && references[at].from < to; at++) {
    const ref = references[at];
    if (ref.from < from || ref.to > to) continue;
    // Keep literal labels literal when they contain Markdown punctuation.
    const label = displayReference(ref);
    const rendered = replace ? replace(ref, label) : label.replace(/[\\`*_[\]<>]/g, '\\$&');
    result += index.source.slice(cursor, ref.from) + rendered;
    cursor = ref.to;
  }
  return result + index.source.slice(cursor, to);
}

function contextIndex(index: DocumentIndex): ContextIndex {
  const cached = indexes.get(index);
  if (cached) return cached;
  const { source } = index;
  const boundaries = new Set<number>([0, source.length]);
  const bounded = (span: Span): Span => ({ from: span.from, to: Math.min(source.length, span.to) });
  const excluded = index.excluded.map(bounded);
  const protectedRanges: Span[] = [...excluded];
  const atomic: Span[] = [], hidden: Span[] = [];
  const addBlock = (span: Span) => {
    const block = bounded(span);
    boundaries.add(block.from); boundaries.add(block.to);
    protectedRanges.push(block);
  };
  for (const span of excluded) {
    const text = source.slice(span.from, span.to);
    if (span.from === 0 && /^---\r?\n/.test(text)) {
      addBlock(span); atomic.push(span); hidden.push(span);
    } else if (text.startsWith('$$')) {
      addBlock(span); atomic.push(span);
      if (text.length < 4 || !text.trimEnd().endsWith('$$')) hidden.push(span);
    } else if (/^(?: {0,3}>\s*)* {0,3}(`{3,}|~{3,})/.test(text)) {
      addBlock(span); atomic.push(span);
    } else if (text.startsWith('$') || text.startsWith('`')) {
      atomic.push(span);
    }
  }
  // The source parser knows which caption belongs to which image/table and
  // which content belongs to a definition. Do not detach their label lines.
  for (const target of index.targets) addBlock(target);
  const lines: Line[] = [];
  let from = 0;
  for (const text of source.split('\n')) {
    lines.push({ from, to: from + text.length, text: text.replace(/\r$/, '') });
    from += text.length + 1;
  }
  const literals = merge(excluded);
  const listStart = (text: string) => /^ {0,3}(?:[-+*][ \t]+|\d{1,9}[.)][ \t]+)/.test(text);
  const quoteStart = (text: string) => /^ {0,3}>/.test(text);
  const tableRule = (text: string) => /^\s*\|?\s*:?-{3,}:?\s*\|(?:\s*:?-{3,}:?\s*\|?\s*)+$/.test(text);
  const interrupts = (text: string) => /^ {0,3}(?:#{1,6}(?:\s|$)|`{3,}|~{3,}|\$\$|>|(?:[-*_][ \t]*){3,}$)/.test(text);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i], literal = containing(literals, line.from);
    if (literal && line.from > literal.from) continue;
    let end = i;
    if (quoteStart(line.text)) {
      // Quoted blank lines are still part of the same callout. Lazy prose
      // continuations also belong to it until an actual blank/new block.
      while (end + 1 < lines.length && lines[end + 1].text.trim()
        && (quoteStart(lines[end + 1].text) || !interrupts(lines[end + 1].text) && !listStart(lines[end + 1].text))) end++;
    } else if (listStart(line.text)) {
      let cursor = i + 1, gap = false;
      while (cursor < lines.length) {
        const text = lines[cursor].text;
        if (!text.trim()) { gap = true; cursor++; continue; }
        if (listStart(text) || /^(?: {2,}|\t)/.test(text) || (!gap && !interrupts(text))) {
          end = cursor++; gap = false;
        } else break;
      }
    } else if (i + 1 < lines.length && line.text.includes('|') && tableRule(lines[i + 1].text)) {
      end = i + 1;
      while (end + 1 < lines.length && lines[end + 1].text.trim() && lines[end + 1].text.includes('|')) end++;
    } else if (/^(?: {4}|\t)/.test(line.text)) {
      let cursor = i + 1;
      while (cursor < lines.length) {
        if (!lines[cursor].text.trim()) { cursor++; continue; }
        if (!/^(?: {4}|\t)/.test(lines[cursor].text)) break;
        end = cursor++;
      }
      atomic.push({ from: line.from, to: lines[end].to });
    } else continue;
    addBlock({ from: line.from, to: lines[end].to });
    i = end;
  }
  for (const heading of index.headings) {
    boundaries.add(heading.focus.from); boundaries.add(heading.focus.to);
  }
  const protectedSpans = merge(protectedRanges);
  for (const match of source.matchAll(/\r?\n[ \t\r]*\n/g)) boundaries.add(match.index + match[0].length);
  const sorted = [...boundaries].filter(at => {
    const range = containing(protectedSpans, at);
    return !range || at === range.from;
  }).sort((a, b) => a - b);
  const hiddenSpans = merge(hidden);
  const blocks: Block[] = [];
  for (let i = 1; i < sorted.length; i++) {
    const from = sorted[i - 1], to = sorted[i];
    if (!source.slice(from, to).trim()) continue;
    const hiddenAt = firstEndingAfter(hiddenSpans, from);
    blocks.push({ from, to, hidden: hiddenAt < hiddenSpans.length && hiddenSpans[hiddenAt].from < to });
  }
  const result = { blocks, atomic: merge(atomic) };
  indexes.set(index, result);
  return result;
}

function merge(spans: Span[]): Span[] {
  const merged: Span[] = [];
  for (const span of [...spans].sort((a, b) => a.from - b.from || a.to - b.to)) {
    const previous = merged.at(-1);
    if (previous && span.from < previous.to) previous.to = Math.max(previous.to, span.to);
    else merged.push({ ...span });
  }
  return merged;
}
/** Non-overlapping source spans, in document order. */
export function firstEndingAfter(spans: Span[], at: number): number {
  let low = 0, high = spans.length;
  while (low < high) { const mid = (low + high) >>> 1; if (spans[mid].to <= at) low = mid + 1; else high = mid; }
  return low;
}
function firstStartingAtOrAfter(spans: Span[], at: number): number {
  let low = 0, high = spans.length;
  while (low < high) { const mid = (low + high) >>> 1; if (spans[mid].from < at) low = mid + 1; else high = mid; }
  return low;
}
function containing(spans: Span[], at: number): Span | undefined {
  const candidate = spans[firstEndingAfter(spans, at)];
  return candidate && candidate.from <= at ? candidate : undefined;
}
