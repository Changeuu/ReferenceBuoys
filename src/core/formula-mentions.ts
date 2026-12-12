import type { DocumentIndex, Reference } from './model';
import { numberedReferencePath } from '../folder-references';

export interface FormulaMentionTarget { path: string; key: string; label: string; from: number }
export interface FormulaMention {
  path: string; from: number; to: number; line: number;
  raw: string; excerpt: string; key: string; label: string;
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

/** A reference belongs to a definition only when its normal destination path
 * and kind/number agree. A bare same-number reference in a sibling stays local. */
export function mentionsInDocument(index: DocumentIndex, path: string, target: FormulaMentionTarget): FormulaMention[] {
  const starts = [0];
  for (let at = index.source.indexOf('\n'); at >= 0; at = index.source.indexOf('\n', at + 1)) starts.push(at + 1);
  const lineAt = (offset: number) => {
    let low = 0, high = starts.length;
    while (low + 1 < high) { const middle = (low + high) >>> 1; if (starts[middle] <= offset) low = middle; else high = middle; }
    return low;
  };
  // The key combines kind and user-assigned label. A definition and an equation
  // with the same number have independent reference lists.
  return index.references.filter(ref => !ref.definition && ref.key === target.key
    && numberedReferencePath(path, ref.noteName) === target.path).sort((a, b) => a.from - b.from).map((ref: Reference) => {
      const line = lineAt(ref.from), start = starts[line], end = (starts[line + 1] ?? index.source.length + 1) - 1;
      const text = index.source.slice(start, end).replace(/\r$/, '');
      const left = Math.max(0, ref.from - start - 52), right = Math.min(text.length, Math.max(left + 160, ref.to - start + 20));
      return { path, from: ref.from, to: ref.to, line, key: ref.key, label: ref.label,
        raw: index.source.slice(ref.from, ref.to),
        excerpt: `${left ? '…' : ''}${text.slice(left, right).trim()}${right < text.length ? '…' : ''}`,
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
