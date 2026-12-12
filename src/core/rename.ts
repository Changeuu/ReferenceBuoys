import { numberedReferencePath } from '../folder-references';
import { headingKey, parseHeadingLink, type NavigationTarget } from './headings';
import type { DocumentIndex, Span } from './model';
import { parseReference } from './parser';

export interface Rename {
  path: string;
  before: DocumentIndex;
  after: DocumentIndex;
  old: NavigationTarget;
  next: NavigationTarget;
}
export interface Revision extends Span { original: string; replacement: string }
export interface HeadingResolver {
  headingPath(linkpath: string, source: string): string | undefined;
  navigationTargets(index: DocumentIndex, key: string): NavigationTarget[];
}

/** Use the edited text range, not the surrounding formula block or paragraph. */
export function labelRange(index: DocumentIndex, target: NavigationTarget): Span | undefined {
  if (target.kind === 'heading') {
    const end = index.source.indexOf('\n', target.from);
    return { from: target.from, to: end === -1 ? index.source.length : end };
  }
  if (target.definition) {
    const raw = index.source.slice(target.definition.from, target.definition.to);
    return { from: target.definition.from + raw.lastIndexOf('{') + 1, to: target.definition.to - 1 };
  }
  return target.labelRange;
}

export function editedTarget(index: DocumentIndex, edit: Span): NavigationTarget | undefined {
  // A point at either edge of the name can be an insertion (e.g. 1.2 -> 1.2a).
  const inside = (item: NavigationTarget) => {
    const span = labelRange(index, item);
    return span && span.from <= edit.from && edit.to <= span.to;
  };
  return index.headings.find(h => h.from <= edit.from && h.focus.to >= edit.to && inside(h))
    ?? index.targets.find(t => t.from <= edit.from && t.to >= edit.to && inside(t));
}

const simplify = (text: string) => text.normalize('NFC').replace(/[*_~\x60]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();

export function occurrences(index: DocumentIndex, target: NavigationTarget): NavigationTarget[] {
  if (target.kind !== 'heading') return index.byKey.get(target.key) ?? [];
  const key = simplify(target.label);
  return index.headings.filter(h => simplify(h.label) === key);
}

export function canSync(change: Rename): boolean {
  const { before, after, old, next } = change;
  if (old.kind !== next.kind || old.key === next.key) return false;
  const was = occurrences(before, old), now = occurrences(after, next);
  if (was.length !== 1 || was[0] !== old || now.length !== 1 || now[0] !== next) return false;
  // A valid TeX tag can introduce table cells, inline math or comments in prose.
  // Never propagate Markdown delimiters into the surrounding document.
  if (/[|$[\]\x60<>]|%%/.test(next.label)) return false;
  if (old.kind !== 'heading') return !(after.byKey.has(old.key) || before.byKey.has(next.key));
  if (next.kind !== 'heading' || before.headings.length !== after.headings.length || old.level !== next.level) return false;
  if (before.headings.indexOf(old) !== after.headings.indexOf(next)) return false;
  // Only plain names can safely be substituted into a wikilink. Refuse split sections,
  // alias delimiters, block ids and Markdown decorations that need interpretation.
  const unsafe = /[#|[\]\r\n^\\*_~\x60<>]/;
  return !unsafe.test(old.label) && !unsafe.test(next.label);
}

/** Check the whole hierarchical link on both snapshots. Obsidian's resolution of
 * a file is not proof that this particular section is the intended destination. */
function headingReplacement(change: Rename, raw: string, resolver: HeadingResolver): string | undefined {
  const { old, next, before, after } = change;
  const hash = raw.indexOf('#'), pipe = raw.indexOf('|');
  const end = pipe < 0 ? raw.length - 2 : pipe;
  const segments = raw.slice(hash + 1, end).split('#');
  const i = segments.findIndex(s => s.trim() === old.label);
  if (i < 0 || segments.some((s, j) => !s.trim() || (j !== i && simplify(s) === simplify(old.label)))) return;
  const previous = segments.join('#').trim();
  segments[i] = segments[i].replace(old.label, () => next.label);
  const replacement = raw.slice(0, hash + 1) + segments.join('#') + raw.slice(end);
  const ref = parseHeadingLink(replacement);
  if (!ref) return;
  const original = resolver.navigationTargets(before, headingKey(previous))[0];
  const resolved = resolver.navigationTargets(after, ref.key)[0];
  if (!original || !resolved || original.from < old.from || original.from >= old.to
    || resolved.from < next.from || resolved.from >= next.to) return;
  // Descendant links must point to the same heading, and all components must be unambiguous.
  if (original.line !== resolved.line || original.kind !== 'heading' || resolved.kind !== 'heading') return;
  for (const [j, segment] of segments.entries()) if (j !== i) {
    const name = simplify(segment);
    if (before.headings.filter(h => simplify(h.label) === name).length !== 1
      || after.headings.filter(h => simplify(h.label) === name).length !== 1) return;
  }
  return replacement;
}

export function planRevisions(change: Rename, sourcePath: string, source: DocumentIndex, resolver: HeadingResolver): Revision[] {
  if (!canSync(change)) return [];
  const edits: Revision[] = [];
  const { old, next, path } = change;
  const push = (from: number, to: number, original: string, replacement: string) => {
    // Editing the text of another heading can break additional links to that heading.
    if (source.headings.some(h => h.from < to && h.focus.to > from)) return;
    edits.push({ from, to, original, replacement });
  };
  if (old.kind === 'heading') {
    for (const ref of source.headingLinks) {
      if (!ref.label.includes(old.label) || resolver.headingPath(ref.linkpath, sourcePath) !== path) continue;
      const raw = source.source.slice(ref.from, ref.to);
      const replacement = headingReplacement(change, raw, resolver);
      if (replacement) push(ref.from, ref.to, raw, replacement);
    }
  } else {
    for (const ref of source.references) {
      if (ref.definition || ref.key !== old.key || numberedReferencePath(sourcePath, ref.noteName) !== path) continue;
      // Text inside a wikilink may be its display alias or even part of a file
      // name. Never change either, including links without a heading subpath.
      const start = source.source.lastIndexOf('\n', ref.from - 1) + 1;
      const prefix = source.source.slice(start, ref.from);
      if (prefix.lastIndexOf('[[') > prefix.lastIndexOf(']]')) continue;
      const raw = source.source.slice(ref.from, ref.to);
      const at = raw.lastIndexOf(old.label);
      if (at <= raw.lastIndexOf('{')) continue;
      const replacement = raw.slice(0, at) + next.label + raw.slice(at + old.label.length);
      const parsed = parseReference(replacement);
      if (!parsed || parsed.definition || parsed.key !== next.key || parsed.noteName !== ref.noteName) continue;
      push(ref.from, ref.to, raw, replacement);
    }
  }
  return edits;
}

/** A checked set of disjoint edits all refers to the same unmodified source. */
export function revise(source: string, edits: Revision[]): string {
  let at = 0, text = '';
  for (const edit of edits) {
    if (edit.from < at || edit.to > source.length || source.slice(edit.from, edit.to) !== edit.original) {
      throw new Error('The original reference changed.');
    }
    text += source.slice(at, edit.from) + edit.replacement;
    at = edit.to;
  }
  return text + source.slice(at);
}
