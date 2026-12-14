import { displayReference, type DocumentIndex, type Reference, type Span } from './model';
import { firstEndingAfter } from './context';
import { numberedReferencePath } from '../folder-references';

export interface FormulaMentionTarget { path: string; key: string; label: string; from: number }
export interface MentionPart {
  kind: 'text' | 'code' | 'reference' | 'hit' | 'math' | 'display';
  text: string;
}
export interface FormulaMention {
  path: string; from: number; to: number; line: number;
  raw: string; excerpt: string; key: string; label: string;
  heading?: string;
  parts?: MentionPart[];
  /** Keep the intended definition with the row so navigation can revalidate it. */
  targetPath: string; targetFrom: number;
}
export type FormulaMentionScope = 'note' | 'folder';
export interface FormulaMentionSource {
  getIndex(path: string): Promise<DocumentIndex | undefined>;
  siblingMarkdownPaths(targetPath: string): string[] | Promise<string[]>;
}
export interface FormulaMentionResult {
  state: 'ready' | 'missing' | 'changed';
  mentions: FormulaMention[];
  ambiguous: boolean;
  unreadablePaths: string[];
}

const parent = (path: string) => path.slice(0, path.lastIndexOf('/') + 1);
const directSibling = (path: string, targetPath: string) => /\.md$/i.test(path) && parent(path) === parent(targetPath);
const check = (signal?: AbortSignal) => { if (signal?.aborted) throw new DOMException('Query cancelled', 'AbortError'); };

// Keep the exact offsets from the live index. Re-parsing a substring could treat
// a cut-off equation as prose or highlight the wrong occurrence on a repeated line.
type Token = Reference | Span;
function excerptTokens(index: DocumentIndex): Token[] {
  const tokens: Token[] = [];
  // Indented TeX and comments can also have excluded ranges *inside* a formula.
  for (const span of [...index.excluded, ...index.references].sort((a, b) => a.from - b.from || b.to - a.to)) {
    if (!tokens.length || tokens[tokens.length - 1].to <= span.from) tokens.push(span);
  }
  return tokens;
}

function excerptFor(source: string, tokens: Token[], start: number, end: number, ref: Reference) {
  let from = Math.max(start, ref.from - 65);
  let to = Math.min(end, Math.max(from + 165, ref.to + 55));
  const first = firstEndingAfter(tokens, from);
  const parts: MentionPart[] = [];
  const text = (value: string) => { if (value) parts.push({ kind: 'text', text: value }); };
  // Include the entire expression at either edge. A very large block or a
  // multiline comment belongs in the passage view, never a fragment in a card.
  const head = tokens[first];
  if (head && head.from < from) from = head.from >= start && head.to - head.from < 2400 ? head.from : head.to;
  if (from > start) text('…');
  let cursor = from;
  for (let i = first; i < tokens.length && tokens[i].from < to; i++) {
    const token = tokens[i];
    if (token.from < cursor) continue;
    if (token.to > to) {
      if (token.to > end || token.to - token.from >= 2400) { to = token.from; break; }
      to = token.to;
    }
    text(source.slice(cursor, token.from));
    cursor = token.to;
    if ('kind' in token) {
      parts.push({ kind: token.from === ref.from ? 'hit' : 'reference', text: displayReference(token) });
    } else if (source[token.from] === '$') {
      const display = source.startsWith('$$', token.from), size = display ? 2 : 1;
      parts.push({ kind: display ? 'display' : 'math', text: source.slice(token.from + size, token.to - size).trim() });
    } else if (source[token.from] === '`') {
      parts.push({ kind: 'code', text: source.slice(token.from, token.to).replace(/^`+|`+$/g, '') });
    }
  }
  text(source.slice(cursor, to));
  if (to < end) text('…');
  return { parts, excerpt: (from > start ? '…' : '') + source.slice(from, to).trim() + (to < end ? '…' : '') };
}

/** A reference belongs to a definition only when its normal destination path
 * and kind/number agree. A bare same-number reference in a sibling stays local. */
export function mentionsInDocument(index: DocumentIndex, path: string, target: FormulaMentionTarget): FormulaMention[] {
  const matches = index.references.filter(ref => !ref.definition && ref.key === target.key
    && numberedReferencePath(path, ref.noteName) === target.path);
  if (!matches.length) return [];
  const tokens = excerptTokens(index);
  let section = -1;
  const starts = [0];
  for (let at = index.source.indexOf('\n'); at >= 0; at = index.source.indexOf('\n', at + 1)) starts.push(at + 1);
  const lineAt = (offset: number) => {
    let low = 0, high = starts.length;
    while (low + 1 < high) { const middle = (low + high) >>> 1; if (starts[middle] <= offset) low = middle; else high = middle; }
    return low;
  };
  // The key combines kind and user-assigned label. A definition and an equation
  // with the same number have independent reference lists.
  return matches.map(ref => {
      const line = lineAt(ref.from), start = starts[line], end = (starts[line + 1] ?? index.source.length + 1) - 1;
      while (section + 1 < index.headings.length && index.headings[section + 1].from <= ref.from) section++;
      return { path, from: ref.from, to: ref.to, line, key: ref.key, label: ref.label,
        raw: index.source.slice(ref.from, ref.to), heading: index.headings[section]?.label,
        ...excerptFor(index.source, tokens, start, index.source[end - 1] === '\r' ? end - 1 : end, ref),
        targetPath: target.path, targetFrom: target.from };
    });
}

/** Invoked only by opening/refreshing the list or explicitly expanding scope.
 * The known source note needs no folder enumeration. Even an overbroad host
 * response is filtered to direct siblings before any extra note is read. */
export async function queryFormulaMentions(host: FormulaMentionSource, target: FormulaMentionTarget,
  scope: FormulaMentionScope = 'note', sourcePath?: string, signal?: AbortSignal): Promise<FormulaMentionResult> {
  check(signal);
  const index = await host.getIndex(target.path); check(signal);
  const result: FormulaMentionResult = { state: 'ready', mentions: [], ambiguous: false, unreadablePaths: [] };
  const definitions = index?.byKey.get(target.key) ?? [];
  if (!index || !definitions.length) { result.state = 'missing'; return result; }
  if (!definitions.some(candidate => candidate.from === target.from)) { result.state = 'changed'; return result; }
  result.ambiguous = definitions.length > 1;
  const paths = [target.path];
  if (sourcePath && sourcePath !== target.path && directSibling(sourcePath, target.path)) paths.push(sourcePath);
  if (scope === 'folder') {
    const siblings = await host.siblingMarkdownPaths(target.path); check(signal);
    for (const path of [...new Set(siblings)].filter(path => directSibling(path, target.path)).sort((a, b) => a.localeCompare(b))) {
      if (!paths.includes(path)) paths.push(path);
    }
  }
  const found = new Map<string, FormulaMention[]>();
  found.set(target.path, mentionsInDocument(index, target.path, target));
  let next = 1;
  const read = async () => {
    while (next < paths.length) {
      check(signal); const path = paths[next++];
      try {
        const other = await host.getIndex(path); check(signal);
        if (other) found.set(path, mentionsInDocument(other, path, target));
        else result.unreadablePaths.push(path);
      } catch {
        check(signal); result.unreadablePaths.push(path);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(4, paths.length - 1) }, read)); check(signal);
  result.mentions = paths.flatMap(path => found.get(path) ?? []);
  return result;
}
