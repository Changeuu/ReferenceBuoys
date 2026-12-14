import { numberedReferencePath } from '../folder-references';
import { displayName, type DocumentIndex, type Span, type TargetKind } from './model';
import { orderedOverlaps } from './ranges';
import { t } from '../i18n';

export type GraphKind = TargetKind | 'heading' | 'note';
interface Anchor {
  kind: GraphKind;
  key: string;
  label: string;
  from: number;
  line: number;
  level?: number;
  identity?: number;
}
interface Citation extends Span {
  kind: GraphKind;
  key: string;
  label: string;
  note?: string;
  excerpt: string;
  raw: string;
  line: number;
}
export interface GraphFile {
  path: string;
  headings: Anchor[];
  targets: Anchor[];
  citations: Citation[];
  invalid: Citation[];
}
export interface GraphNode extends Anchor {
  id: string;
  title: string;
  note: GraphNote;
  parent?: GraphNode;
  incoming: GraphEdge[];
  outgoing: GraphEdge[];
}
export interface GraphNote {
  path: string;
  title: string;
  nodes: GraphNode[];
  sections: GraphNode[];
  root: GraphNode;
}
export interface GraphEdge {
  source: GraphNode;
  target: GraphNode;
  hits: Citation[];
}
export type GraphProblem = 'missing' | 'duplicate' | 'ambiguous' | 'invalid';
export interface GraphIssue {
  kind: GraphProblem;
  source: GraphNode;
  label: string;
  line: number;
  from: number;
  raw: string;
}
export interface Graph {
  notes: GraphNote[];
  nodes: GraphNode[];
  edges: GraphEdge[];
  issues: GraphIssue[];
  unchecked: Set<string>;
}
export type LinkResolver = (name: string, source: string) => string | undefined;
export type HeadingResolver = (file: GraphFile, key: string) => number | undefined;

// A folder graph keeps just locations and short excerpts, never the full text or rendered TeX.
export function summarizeGraphFile(path: string, index: DocumentIndex): GraphFile {
  const { source } = index;
  const headings = index.headings.map(({ kind, key, label, from, line, level }) => ({
    kind,
    key,
    label,
    from,
    line,
    level
  }));
  const targets = index.targets.map(({ kind, key, label, from, line, labelRange }) => ({
    kind,
    key,
    label,
    from,
    line,
    identity: labelRange?.from
  }));
  const marked = new Set(index.targets.map((r) => r.definition?.from));
  const refs: Array<Span & Pick<Citation, 'kind' | 'key' | 'label' | 'note'> & { invalid?: boolean }> = [];
  for (const r of index.references) {
    if (r.definition && marked.has(r.from)) continue;
    refs.push({
      from: r.from,
      to: r.to,
      key: r.key,
      label: r.label,
      kind: r.kind,
      note: r.noteName,
      invalid: r.definition
    });
  }
  for (const r of index.headingLinks) refs.push({ ...r, note: r.linkpath });
  // Plain note links are only shown on the map. Embeds, block links and native clicks are untouched.
  const blocked = orderedOverlaps(index.excluded);
  for (const match of source.matchAll(/\[\[([^#[\]|\r\n]+)(?:\|[^\]\r\n]*)?\]\]/g)) {
    const from = match.index,
      to = from + match[0].length,
      note = match[1].trim();
    let i = from;
    while (i && source[i - 1] === '\\') i--;
    if (!note || (from - i) % 2 || source[from - 1] === '!' || blocked(from, to)) continue;
    refs.push({ kind: 'note', key: '', label: note, note, from, to });
  }
  const citations: Citation[] = [],
    invalid: Citation[] = [];
  let cursor = 0,
    line = 0,
    start = 0;
  for (const ref of refs.sort((a, b) => a.from - b.from)) {
    while (cursor < ref.from)
      if (source[cursor++] === '\n') {
        start = cursor;
        line++;
      }
    const left = Math.max(ref.from - 45, start),
      text = source.slice(left, Math.min(ref.to + 62, left + 180)).split(/\r?\n/, 1)[0];
    (ref.invalid ? invalid : citations).push({
      ...ref,
      line,
      raw: source.slice(ref.from, ref.to),
      excerpt:
        (left > start ? '…' : '') +
        text.trim() +
        (left + text.length < source.length && !/[\n\r]/.test(source[left + text.length]) ? '…' : '')
    });
  }
  return { path, headings, targets, citations, invalid };
}

export function graphDestination(path: string, ref: Citation, resolve: LinkResolver): string | undefined {
  if (ref.kind === 'heading' || ref.kind === 'note') return ref.note ? resolve(ref.note, path) : path;
  return numberedReferencePath(path, ref.note);
}

export function buildGraph(
  files: GraphFile[],
  rootPath: string,
  resolve: LinkResolver,
  exists: (path: string) => boolean,
  matchHeading?: HeadingResolver,
  include?: (path: string) => boolean
): Graph {
  const scoped = include ? files.filter(file => include(file.path)) : files;
  const notes = new Map<string, GraphNote>(),
    targets = new Map<GraphNote, Map<string, GraphNode[]>>();
  const edges: GraphEdge[] = [],
    issues: GraphIssue[] = [],
    unchecked = new Set<string>();
  const byPath = new Map(scoped.map((file) => [file.path, file]));
  const add = (note: GraphNote, a: Anchor, title: string): GraphNode => {
    const node: GraphNode = {
      ...a,
      title,
      note,
      id: JSON.stringify([note.path, a.key, a.identity ?? a.from]),
      incoming: [],
      outgoing: []
    };
    note.nodes.push(node);
    return node;
  };
  const section = (note: GraphNote, at: number) => {
    let lo = 0,
      hi = note.sections.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (note.sections[mid].from <= at) lo = mid + 1;
      else hi = mid;
    }
    return note.sections[lo - 1] ?? note.root;
  };
  const used = new Set<GraphNode>();
  const problem = (kind: GraphProblem, source: GraphNode, ref: Anchor | Citation) => {
    issues.push({
      kind,
      source,
      from: ref.from,
      line: ref.line,
      label: ref.label,
      raw: 'raw' in ref ? ref.raw : source.title
    });
    used.add(source);
  };
  for (const file of scoped) {
    const title = file.path.split('/').at(-1)!.replace(/\.md$/i, '');
    const note: GraphNote = { path: file.path, title, nodes: [], sections: [], root: undefined! };
    notes.set(file.path, note);
    note.root = add(note, { kind: 'note', label: title, key: '', from: 0, line: 0 }, t('正文', 'Note'));
    const keys = new Map<string, GraphNode[]>();
    targets.set(note, keys);
    for (const h of file.headings) note.sections.push(add(note, h, h.label));
    for (const a of file.targets) {
      const node = add(
        note,
        a,
        a.kind === 'note' || a.kind === 'heading' ? a.label : displayName({ kind: a.kind, label: a.label })
      );
      node.parent = section(note, a.from);
      const list = keys.get(a.key) ?? [];
      list.push(node);
      keys.set(a.key, list);
    }
    for (const list of keys.values()) if (list.length > 1) for (const n of list) problem('duplicate', n, n);
    for (const ref of file.invalid) problem('invalid', section(note, ref.from), ref);
  }
  const joined = new Map<GraphNode, Map<GraphNode, GraphEdge>>();
  const headingCache = new Map<GraphNote, Map<string, GraphNode[]>>();
  for (const file of scoped) {
    const note = notes.get(file.path)!;
    for (const ref of file.citations) {
      const path = graphDestination(file.path, ref, resolve);
      // Intentionally excluded targets should not appear as failed checks.
      if (path && include && !include(path)) continue;
      const a = section(note, ref.from),
        dest = path && notes.get(path);
      if (!dest) {
        if (path && exists(path)) unchecked.add(path);
        else if (
          !(
            ref.kind === 'note' &&
            /\.(?:png|pdf|gif|bmp|jpe?g|webp|avif|svg|mp[34]|ogg|wav|mov|webm|canvas|base)$/i.test(ref.label)
          )
        )
          problem('missing', a, ref);
        continue;
      }
      let list: GraphNode[];
      if (ref.kind === 'heading') {
        const cache = headingCache.get(dest) ?? new Map<string, GraphNode[]>();
        headingCache.set(dest, cache);
        let matches = cache.get(ref.key);
        if (!matches) {
          const normalize = (s: string) =>
            s
              .replace(/[*_\x60]/g, '')
              .replace(/\s+/g, ' ')
              .trim()
              .toLowerCase();
          const resolved = matchHeading?.(byPath.get(dest.path)!, ref.key);
          const label = ref.label.split('#').pop()!;
          const exact = dest.sections.filter((n) => normalize(n.label) === normalize(ref.label));
          const simple = dest.sections.filter((n) => normalize(n.label) === normalize(label));
          matches = exact.length ? exact : simple;
          if (resolved !== undefined && (ref.label.includes('#') || matches.length <= 1)) {
            const first = dest.sections.find((n) => n.from === resolved);
            if (first) matches = [first];
          } else if (ref.label.includes('#') && !exact.length && resolved === undefined) matches = [];
          cache.set(ref.key, matches);
        }
        list = matches;
      } else if (ref.kind === 'note') list = [dest.root];
      else list = targets.get(dest)!.get(ref.key) ?? [];
      if (list.length !== 1) {
        problem(list.length ? 'ambiguous' : 'missing', a, ref);
        continue;
      }
      const b = list[0];
      const outgoing = joined.get(a) ?? new Map<GraphNode, GraphEdge>();
      joined.set(a, outgoing);
      let line = outgoing.get(b);
      if (!line) {
        line = { source: a, target: b, hits: [] };
        outgoing.set(b, line);
        edges.push(line);
        a.outgoing.push(line);
        b.incoming.push(line);
        used.add(a);
        used.add(b);
      }
      line.hits.push(ref);
    }
  }
  // No invented edges for containment. Unused targets never occupy the overview.
  const visible = [...notes.values()].filter((n) =>
    (!include && n.path === rootPath) || n.nodes.some((p) => used.has(p))
  );
  for (const n of visible) {
    n.nodes = n.nodes.filter((p) => used.has(p));
    if (!n.nodes.length) n.nodes.push(n.root);
  }
  return { notes: visible, nodes: visible.flatMap((n) => n.nodes), edges, issues, unchecked };
}
