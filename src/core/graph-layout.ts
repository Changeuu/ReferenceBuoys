import type { Graph, GraphNote, GraphNode, GraphEdge } from './graph';

interface Point {
  x: number;
  y: number;
  r: number;
}
export interface Cloud extends Point {
  note: GraphNote;
  color: string;
  points: Dot[];
}
export interface Dot extends Point {
  node: GraphNode;
  cloud: Cloud;
  rank: number;
}
export interface Strand {
  a: Dot;
  b: Dot;
  edge: GraphEdge;
  score: number;
  bridge?: boolean;
}
const colors = ['#b299fc', '#72c5e4', '#79c9af', '#8d9fec', '#dc9dca', '#e3b17f', '#67babb', '#c4a5ee'];
const sectionKey = (n: GraphNode) => n.kind === 'heading' || n.kind === 'note';
const turn = Math.PI * (3 - Math.sqrt(5));
const limit = (n: number, b: number) => Math.max(-b, Math.min(b, n));
function repel(a: Point, b: Point, space: number, rate: number): void {
  const x = a.x - b.x,
    y = a.y - b.y,
    d = Math.hypot(x, y) || 0.01;
  const push = ((a.r + b.r + space - d) * rate) / d;
  if (push <= 0) return;
  a.x += x * push;
  a.y += y * push;
  b.x -= x * push;
  b.y -= y * push;
}
function hash(s: string): number {
  let n = 5381;
  for (let i = 0; i < s.length; i++) n = (Math.imul(n, 33) ^ s.charCodeAt(i)) >>> 0;
  return n / 4294967296;
}
const count = (arr: GraphEdge[]) => arr.reduce((a, b) => a + b.hits.length, 0);
export function arrange(graph: Graph, root: string, aspect: number) {
  const origin = graph.notes.find((n) => n.path === root);
  const ordered = [...graph.notes].sort(
    (a, b) =>
      Number(b === origin) - Number(a === origin) || b.nodes.length - a.nodes.length || a.path.localeCompare(b.path)
  );
  const stretch = Math.sqrt(Math.max(0.55, Math.min(2, aspect)));
  const clouds: Cloud[] = [],
    dots = new Map<GraphNode, Dot>();
  for (const [i, note] of ordered.entries()) {
    const r = 42 + 16 * Math.sqrt(Math.min(120, note.nodes.length)),
      angle = i * turn,
      distance = i ? 105 * Math.sqrt(i) + r : 0;
    const cloud: Cloud = {
      note,
      color: colors[i % colors.length],
      x: Math.cos(angle) * distance * stretch,
      y: (Math.sin(angle) * distance) / stretch,
      r,
      points: []
    };
    clouds.push(cloud);
    for (const node of note.nodes) {
      const countIn = count(node.incoming),
        countOut = count(node.outgoing);
      const section = node.kind === 'heading' || node.kind === 'note';
      const radius = section ? 5 + Math.min(5, Math.sqrt(countIn + countOut)) : 2.1 + Math.min(5, Math.sqrt(countIn));
      const dot: Dot = { node, cloud, x: 0, y: 0, r: radius, rank: countIn * 2 + countOut + (section ? 12 : 0) };
      dots.set(node, dot);
      cloud.points.push(dot);
    }
  }
  const pairs = new Map<string, { a: Cloud; b: Cloud; strength: number }>();
  const paths: Strand[] = graph.edges.map((edge) => {
    const a = dots.get(edge.source)!,
      b = dots.get(edge.target)!;
    if (a.cloud !== b.cloud) {
      const key = JSON.stringify([a.cloud.note.path, b.cloud.note.path]);
      const pair = pairs.get(key) ?? { a: a.cloud, b: b.cloud, strength: 0 };
      pair.strength += edge.hits.length;
      pairs.set(key, pair);
    }
    return {
      a,
      b,
      edge,
      score:
        hash(a.node.id + b.node.id) * 0.52 + Math.min(0.37, b.rank * 0.035) + Math.min(0.3, edge.hits.length * 0.075)
    };
  });
  // A density filter should not sever the only connection between two chapters.
  const bridges = new Map<string, Strand>();
  for (const strand of paths) {
    const a = strand.a.cloud.note.path,
      b = strand.b.cloud.note.path;
    const key = JSON.stringify([a, b, sectionKey(strand.b.node)]);
    if ((bridges.get(key)?.score ?? -1) < strand.score) bridges.set(key, strand);
  }
  for (const strand of bridges.values()) strand.bridge = true;
  // Settle once, never on pointer motion or every animation frame.
  // Bound repulsion in very large folders by using spatial bins.
  const separate = (space: number) => {
    const cells = new Map<string, Cloud[]>(),
      span = 480;
    for (const c of clouds) {
      const ix = Math.floor(c.x / span),
        iy = Math.floor(c.y / span);
      for (let x = ix - 1; x <= ix + 1; x++)
        for (let y = iy - 1; y <= iy + 1; y++) {
          const key = x + ',' + y;
          for (const other of cells.get(key) ?? []) repel(c, other, space, 0.51);
        }
      const key = ix + ',' + iy;
      const bucket = cells.get(key) ?? [];
      bucket.push(c);
      cells.set(key, bucket);
    }
  };
  for (let step = 0; step < (clouds.length > 140 ? 12 : 62); step++) {
    for (const { a, b, strength } of pairs.values()) {
      const x = a.x - b.x,
        y = a.y - b.y,
        len = Math.max(1, Math.hypot(x, y));
      const f = (Math.max(0, len - a.r - b.r - 32) * Math.min(0.036, Math.sqrt(strength) * 0.009)) / len;
      a.x -= x * f;
      a.y -= y * f;
      b.x += x * f;
      b.y += y * f;
    }
    for (const [i, c] of clouds.entries()) {
      const k = i ? 0.018 : 0.32;
      c.x *= 1 - k / stretch;
      c.y *= 1 - k * stretch;
    }
    separate(32);
  }
  for (let pass = 0; pass < 24; pass++) separate(14);
  if (clouds.length > 1) {
    const xs = clouds.map((c) => c.x),
      ys = clouds.map((c) => c.y);
    const ratio = (Math.max(...xs) - Math.min(...xs) + 100) / (Math.max(...ys) - Math.min(...ys) + 100);
    const target = Math.min(2, Math.max(0.5, aspect));
    for (const c of clouds) {
      if (ratio < target) c.x *= Math.min(1.38, target / ratio);
      else c.y *= Math.min(1.38, ratio / target);
    }
  }
  const traffic = new Map<Dot, Dot[]>();
  for (const { a, b } of paths) {
    const list = traffic.get(b) ?? [];
    list.push(a);
    traffic.set(b, list);
  }
  for (const c of clouds) {
    const sorted = [...c.points].sort((a, b) => b.rank - a.rank);
    const sections = sorted.filter((p) => p.node.kind === 'note' || p.node.kind === 'heading');
    const anchors = new Map<Dot, { x: number; y: number }>();
    for (const [i, p] of sections.entries()) {
      const f = (c.r - 23) * 0.87 * Math.sqrt((i + 0.3) / sections.length);
      p.x = Math.cos(i * turn) * f;
      p.y = Math.sin(i * turn) * f;
      anchors.set(p, { x: p.x, y: p.y });
    }
    for (const [i, p] of sorted.entries())
      if (!anchors.has(p)) {
        const owner = p.node.parent && dots.get(p.node.parent);
        const f = (c.r - 18) * Math.sqrt((i + 0.5) / sorted.length);
        p.x = Math.cos(i * turn) * f;
        p.y = Math.sin(i * turn) * f;
        const anchor = owner ?? p;
        if (owner && sorted.length < 130) {
          p.x = p.x * 0.64 + owner.x * 0.36;
          p.y = p.y * 0.64 + owner.y * 0.36;
        }
        anchors.set(p, { x: anchor.x, y: anchor.y });
      }
    // Bound quadratic force work. Large notes use stable radial slots beyond the highest-ranked hubs.
    const active = sorted.slice(0, 145);
    const gap = active.length < 16 ? 27 : active.length < 70 ? 17 : 10;
    for (let tick = 0; tick < 44; tick++) {
      for (const [i, p] of active.entries()) {
        const base = anchors.get(p)!;
        p.x += (base.x - p.x) * 0.032;
        p.y += (base.y - p.y) * 0.032;
        const incoming = traffic.get(p);
        if (incoming)
          for (const a of incoming) {
            const pull = 0.045 / Math.max(1, incoming.length);
            p.x += limit(a.x + a.cloud.x - c.x - p.x, 64) * pull;
            p.y += limit(a.y + a.cloud.y - c.y - p.y, 64) * pull;
          }
        for (let j = 0; j < i; j++) repel(p, active[j], gap, 0.46);
        const d = Math.hypot(p.x, p.y),
          max = c.r - p.r - 11;
        if (d > max) {
          p.x *= max / d;
          p.y *= max / d;
        }
      }
    }
  }
  for (const c of clouds)
    for (const p of c.points) {
      const bound = Math.min(1, (c.r - p.r - 6) / Math.max(0.1, Math.hypot(p.x, p.y)));
      p.x = p.x * bound + c.x;
      p.y = p.y * bound + c.y;
    }
  return { clouds, dots, paths };
}
export type Layout = ReturnType<typeof arrange>;
