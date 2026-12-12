import { MarkdownRenderer, type App, type Component } from 'obsidian';
import { displayReference, type DocumentIndex, type Reference, type Span } from '../core/model';
import type { HeadingReference, PreviewReference } from '../core/headings';
import { indexDocument } from '../core/parser';
import { createDetachedEl, createDetachedFragment } from './document-dom';

export type PreviewSourceKind = 'math' | 'reference';
export interface PreviewSourceBinding { raw: string; kind: PreviewSourceKind }
export interface PreviewSourceOptions {
  /** Context pages use selectable labels. Compact previews use inline buttons. */
  references?: 'compact' | 'labels';
  headingLinks?: boolean;
  /** Retain the surrounding document's literal/Markdown context for page slices. */
  index?: DocumentIndex;
  span?: Span;
}
interface MathToken extends Span { raw: string; display: boolean; math: string }
interface Tokens { math: MathToken[]; references: Reference[]; headings: HeadingReference[] }
interface Placeholder { value: string; raw: string; label: string; ref?: PreviewReference; button: boolean }
const links = new WeakMap<Element, PreviewReference>();
export function previewLink(el: Element): PreviewReference | undefined { return links.get(el); }

const bindings = new WeakMap<Element, PreviewSourceBinding>();
const tokenCache = new WeakMap<DocumentIndex, Tokens>();
const renders = new WeakMap<HTMLElement, () => void>();
let serial = 0;

/** Bind the original token, never a reconstruction from its rendered label. */
export function bindPreviewSource(el: Element, raw: string, kind: PreviewSourceKind): void {
  const previous = bindings.get(el);
  if (previous?.raw === raw && previous.kind === kind) return;
  bindings.set(el, { raw, kind });
  el.classList.add(kind === 'math' ? 'reflo-copy-math' : 'reflo-copy-reference');
  const EventConstructor = el.ownerDocument.defaultView?.Event;
  if (EventConstructor) el.dispatchEvent(new EventConstructor('reflo-preview-source-bound', { bubbles: true }));
}

/** Exact-element lookup: callers walk the original DOM, not a cloned fragment. */
export function previewSource(el: Element): PreviewSourceBinding | undefined {
  return bindings.get(el);
}

/** Render original Markdown once, preserving native links, math and postprocessors.
 * Plain context labels use unique text placeholders so an ordinary “（式 1.2）”
 * elsewhere can never be mistaken for the reference that produced that label. */
export async function renderPreviewMarkdown(app: App, markdown: string, el: HTMLElement,
  path: string, component: Component, options: PreviewSourceOptions = {}): Promise<void> {
  renders.get(el)?.();
  if (!markdown.includes('$') && !markdown.includes('@') && !(options.headingLinks && markdown.includes('[['))) {
    await MarkdownRenderer.render(app, markdown, el, path, component);
    return;
  }
  const supplied = options.index && options.span
    && options.index.source.slice(options.span.from, options.span.to) === markdown;
  const index = supplied ? options.index! : indexDocument(markdown);
  const span = supplied ? options.span! : { from: 0, to: markdown.length };
  const all = sourceTokens(index);
  const math = within(all.math, span);
  const references = within(all.references, span);
  const placeholders = new Map<string, Placeholder>();
  let rendered = markdown;
  const headings = options.headingLinks ? within(all.headings, span) : [];
  if (references.length || headings.length) {
    let prefix: string;
    do { prefix = `REFLOSOURCE${++serial}Q${Math.random().toString(36).slice(2)}TOKEN`; }
    while (markdown.includes(prefix));
    // Bypass body postprocessors for links in the preview. These only respond
    // to explicit activation, so hovering never opens another preview.
    let cursor = span.from;
    rendered = '';
    for (const ref of [...references, ...headings].sort((a, b) => a.from - b.from)) {
      if (ref.from < cursor) continue;
      const value = `${prefix}${placeholders.size}END`;
      const raw = index.source.slice(ref.from, ref.to);
      const label = ref.kind === 'heading' ? ref.alias || ref.label : displayReference(ref);
      const link = ref.kind === 'heading' || !ref.definition ? ref : undefined;
      placeholders.set(value, { value, raw, label, ref: link,
        button: options.references !== 'labels' && !!link && link.kind !== 'heading' });
      rendered += index.source.slice(cursor, ref.from) + value;
      cursor = ref.to;
    }
    rendered += index.source.slice(cursor, span.to);
  }
  if (!math.length && !placeholders.size) {
    await MarkdownRenderer.render(app, markdown, el, path, component);
    return;
  }

  let active = true, completed = false;
  const ownedMath = new Set<Element>();
  const clearMath = () => {
    for (const element of ownedMath) {
      bindings.delete(element); element.classList.remove('reflo-copy-math');
    }
    ownedMath.clear();
  };
  const refresh = () => {
    if (!active || renders.get(el) !== dispose) return;
    if (placeholders.size) restoreLabels(el, placeholders);
    if (completed && math.length) bindMath(el, math, ownedMath, clearMath);
  };
  // Some Markdown postprocessors finish math or embedded content later. Watch
  // this render only; register cleanup before awaiting a potentially slow render.
  const Observer = el.ownerDocument.defaultView?.MutationObserver;
  const observer = Observer ? new Observer(refresh) : undefined;
  const dispose = () => {
    if (!active) return;
    active = false; observer?.disconnect(); clearMath();
    if (renders.get(el) === dispose) renders.delete(el);
  };
  renders.set(el, dispose);
  component.register(dispose);
  observer?.observe(el, { childList: true, characterData: true, subtree: true });
  try {
    await MarkdownRenderer.render(app, rendered, el, path, component);
    completed = true;
    refresh();
  } catch (error) { dispose(); throw error; }
}

function restoreLabels(root: HTMLElement, placeholders: Map<string, Placeholder>): void {
  const doc = root.ownerDocument;
  const walker = doc.createTreeWalker(root, 4 /* SHOW_TEXT */);
  const nodes: Text[] = [];
  let node: Node | null;
  while ((node = walker.nextNode())) nodes.push(node as Text);
  for (const text of nodes) {
    if (!text.data.includes('REFLOSOURCE')) continue;
    const matches: Array<Placeholder & { from: number }> = [];
    // A chapter can contain hundreds of links. Scan each text node once and
    // check exact tokens from this render, rather than testing every token.
    for (const token of text.data.matchAll(/REFLOSOURCE\d+Q[a-z0-9]*TOKEN\d+END/g)) {
      const placeholder = placeholders.get(token[0]);
      if (placeholder) matches.push({ ...placeholder, from: token.index });
    }
    if (!matches.length) continue;
    const fragment = createDetachedFragment(doc);
    let cursor = 0;
    const literal = text.parentElement?.closest('code, pre, script, style, mjx-container, a, button, .internal-embed');
    for (const match of matches) {
      fragment.append(doc.createTextNode(text.data.slice(cursor, match.from)));
      if (literal) fragment.append(doc.createTextNode(match.raw));
      else {
        const label = createDetachedEl(doc, match.button ? 'button' : 'span');
        label.textContent = match.label;
        if (match.ref) {
          links.set(label, match.ref);
          label.addClass('reflo-preview-link');
          if (match.button) {
            label.setAttribute('type', 'button');
            label.addClass('reflo-reference', `reflo-${match.ref.kind}`);
          } else {
            label.tabIndex = 0;
            label.setAttribute('role', 'link');
          }
        }
        bindPreviewSource(label, match.raw, 'reference');
        fragment.append(label);
      }
      cursor = match.from + match.value.length;
    }
    fragment.append(doc.createTextNode(text.data.slice(cursor)));
    text.replaceWith(fragment);
  }
}

function bindMath(root: HTMLElement, source: MathToken[], owned: Set<Element>, clear: () => void): void {
  const elements = [...root.querySelectorAll<HTMLElement>('mjx-container')].filter(element =>
    !element.parentElement?.closest('mjx-container, .internal-embed, code, pre'));
  // The source and rendered math must form a complete, ordered correspondence.
  // Never shift later formulas because a renderer skipped one or an embed added
  // another; tags and visible mathematical text cannot identify occurrences.
  const metadata = elements.map(mathMetadata);
  const ordered = elements.length === source.length && elements.every((element, at) =>
    (element.getAttribute('display') === 'true') === source[at].display
      && (metadata[at] === undefined || metadata[at] === normalizeMath(source[at].math)));
  if (!ordered) {
    clear();
    // When native metadata identifies a formula, still bind that known token.
    // Equal TeX with different original whitespace/delimiters is ambiguous:
    // preserve no guessed source unless all matching raw tokens are identical.
    const verified = new Map<string, string | undefined>();
    for (const token of source) {
      const key = `${token.display}:${normalizeMath(token.math)}`;
      verified.set(key, !verified.has(key) || verified.get(key) === token.raw ? token.raw : undefined);
    }
    elements.forEach((element, at) => {
      if (metadata[at] === undefined) return;
      const raw = verified.get(`${element.getAttribute('display') === 'true'}:${metadata[at]}`);
      if (raw !== undefined) { bindPreviewSource(element, raw, 'math'); owned.add(element); }
    });
    return;
  }
  const present = new Set<Element>(elements);
  for (const previous of owned) if (!present.has(previous)) {
    bindings.delete(previous); previous.classList.remove('reflo-copy-math'); owned.delete(previous);
  }
  elements.forEach((element, at) => {
    bindPreviewSource(element, source[at].raw, 'math'); owned.add(element);
  });
}

const normalizeMath = (math: string) => math.replace(/\r\n/g, '\n').trim();

function mathMetadata(element: Element): string | undefined {
  const annotation = element.querySelector('annotation[encoding="application/x-tex"]')?.textContent;
  if (annotation != null) return normalizeMath(annotation);
  const supplied = element.getAttribute('data-tex') ?? element.closest('.math')?.getAttribute('data-tex');
  if (supplied == null) return;
  const text = supplied.trim(), delimiter = text.startsWith('$$') ? '$$' : '$';
  return normalizeMath(text.startsWith('$') && text.length >= delimiter.length * 2 && text.endsWith(delimiter)
    ? text.slice(delimiter.length, -delimiter.length) : text);
}

function sourceTokens(index: DocumentIndex): Tokens {
  const previous = tokenCache.get(index);
  if (previous) return previous;
  const protectedRanges = destinations(index.source, merge(index.excluded));
  const referenceRanges = merge(protectedRanges);
  const mathRanges = merge(protectedRanges.filter(span => !span.referenceOnly));
  const protectedAt = (at: number, math = false) => inRanges(math ? mathRanges : referenceRanges, at);
  const math: MathToken[] = [];
  const seen = new Set<string>();
  for (const range of index.excluded) {
    if (index.source[range.from] !== '$' || protectedAt(range.from, true)) continue;
    let raw = index.source.slice(range.from, range.to);
    const display = raw.startsWith('$$'), delimiter = display ? '$$' : '$';
    if (raw.length < delimiter.length * 2 || !raw.endsWith(delimiter)) continue;
    let escapes = 0;
    for (let at = raw.length - delimiter.length - 1; at >= 0 && raw[at] === '\\'; at--) escapes++;
    if (escapes % 2) continue;
    const key = `${range.from}:${range.to}`;
    if (seen.has(key)) continue;
    seen.add(key);
    // A quoted Markdown equation has > on continuation lines. Those are not
    // TeX and would make the copied standalone dollar block invalid.
    const lineStart = index.source.lastIndexOf('\n', range.from - 1) + 1;
    const prefix = index.source.slice(lineStart, range.from);
    if (/^\s*(?:>\s*)+$/.test(prefix)) {
      const depth = (prefix.match(/>/g) ?? []).length;
      raw = raw.replace(new RegExp(`^ {0,3}(?:> ?){${depth}}`, 'gm'), '');
    }
    math.push({ ...range, raw, display, math: raw.slice(delimiter.length, -delimiter.length) });
  }
  math.sort((a, b) => a.from - b.from || a.to - b.to);
  const validHeadings = new Set(protectedRanges.filter(span => span.wikilink).map(span => span.from));
  const tokens = { math, references: index.references.filter(ref => !protectedAt(ref.from)),
    headings: index.headingLinks.filter(ref => validHeadings.has(ref.from)) };
  tokenCache.set(index, tokens);
  return tokens;
}

/** Keep tokens in link destinations, image descriptions, wikilinks and HTML
 * attributes literal. Replacing even a temporary token there would change URLs. */
interface Destination extends Span { referenceOnly?: boolean; wikilink?: boolean }
function destinations(source: string, excluded: Span[]): Destination[] {
  const result: Destination[] = [];
  for (const match of source.matchAll(/!?\[\[[^\r\n]*?\]\]|<(?:\/?[A-Za-z][\w:-]*(?=[\s/>])|[A-Za-z][\w+.-]*:)(?:[^<>"']|"[^"]*"|'[^']*')*>|\b(?:https?|mailto):[^\s<>)\]]+|^ {0,3}\[[^\]\r\n]+\]:[^\r\n]*/gm)) {
    if (inRanges(excluded, match.index)) continue;
    result.push({ from: match.index, to: match.index + match[0].length, wikilink: match[0].startsWith('[[') });
  }
  const escaped = (at: number) => {
    let backslashes = 0;
    while (at > 0 && source[--at] === '\\') backslashes++;
    return backslashes % 2 === 1;
  };
  const linkKey = (label: string) => label.trim().replace(/\s+/g, ' ').toLowerCase();
  const linkDefinitions = new Set([...source.matchAll(/^ {0,3}\[([^\]\r\n]+)\]:/gm)]
    .filter(match => !inRanges(excluded, match.index)).map(match => linkKey(match[1])));
  for (const match of source.matchAll(/\[([^[\]\r\n]+)\](?:[ \t]*\[([^[\]\r\n]*)\])?/g)) {
    if (inRanges(excluded, match.index) || escaped(match.index) || source[match.index + match[0].length] === '(') continue;
    if (!linkDefinitions.has(linkKey(match[2] || match[1]))) continue;
    // A shortcut reference link uses its visible label as its destination key.
    // Keep it intact, while still allowing real math in that label to be bound.
    result.push({ from: match.index, to: match.index + match[0].length, referenceOnly: true });
    if (match[2]) {
      const start = match.index + match[0].lastIndexOf('[');
      result.push({ from: start, to: match.index + match[0].length });
    }
  }
  const openings: number[] = [];
  for (let at = 0; at < source.length; at++) {
    if (source[at] === '\n' || source[at] === '\r') { openings.length = 0; continue; }
    if ((source[at] !== '[' && source[at] !== ']') || inRanges(excluded, at) || escaped(at)) continue;
    if (source[at] === '[') { openings.push(at); continue; }
    const start = openings.pop();
    if (start === undefined) continue;
    if (source[start - 1] === '!' && !escaped(start - 1)) result.push({ from: start - 1, to: at + 1 });
    if (source[at + 1] !== '(') continue;
    let end = at + 2, depth = 1;
    for (; end < source.length && source[end] !== '\n' && source[end] !== '\r'; end++) {
      if (escaped(end)) continue;
      if (source[end] === '(') depth++;
      else if (source[end] === ')' && --depth === 0) break;
    }
    // An unfinished link is plain Markdown, not a destination stretching
    // through the rest of a chapter. Only a completed same-line target counts.
    if (!depth) result.push({ from: at + 1, to: end + 1 });
    at = end;
  }
  return result;
}

function within<T extends Span>(items: T[], span: Span): T[] {
  let low = 0, high = items.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (items[mid].from < span.from) low = mid + 1; else high = mid;
  }
  const result: T[] = [];
  for (let at = low; at < items.length && items[at].from < span.to; at++) {
    if (items[at].to <= span.to) result.push(items[at]);
  }
  return result;
}

function merge(spans: Span[]): Span[] {
  const result: Span[] = [];
  for (const span of [...spans].sort((a, b) => a.from - b.from || a.to - b.to)) {
    const previous = result.at(-1);
    if (previous && span.from <= previous.to) previous.to = Math.max(previous.to, span.to);
    else result.push({ from: span.from, to: span.to });
  }
  return result;
}

function inRanges(spans: Span[], at: number): boolean {
  let low = 0, high = spans.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (spans[mid].to <= at) low = mid + 1; else high = mid;
  }
  return low < spans.length && spans[low].from <= at;
}
