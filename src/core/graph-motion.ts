import type { Cloud, Dot, Layout } from './graph-layout';

export type Movable = Cloud | Dot;
type Body = {
  home: Movable;
  x: number; y: number; r: number;
  dx: number; dy: number;
  vx: number; vy: number;
  tx: number; ty: number;
  parent?: Body;
};
const body = (home: Movable, parent?: Body): Body => ({
  home, x: home.x, y: home.y, r: home.r, dx: 0, dy: 0, vx: 0, vy: 0, tx: 0, ty: 0, parent
});

/**
 * The layout is the rest state. Integrate only offsets from that state so
 * neither frame rate nor interaction history can distort the saved layout.
 * Dot offsets are relative to the moving note, not the viewport.
 */
export class GraphMotion {
  private readonly positions = new Map<Movable, Body>();
  private readonly clouds: Body[] = [];
  private readonly links = new Map<Body, Set<Body>>();
  private held?: Body;
  private origin = { x: 0, y: 0 };
  private time = 0;
  private entering: boolean;
  active = false;

  constructor(layout: Layout, reduced: boolean, previous?: GraphMotion) {
    const old = new Map<string, Body>();
    if (previous && !reduced) {
      for (const [key, b] of previous.positions) old.set('node' in key ? key.node.id : key.note.path, b);
    }
    this.entering = !reduced && !old.size && !!layout.clouds.length;
    for (const [i, c] of layout.clouds.entries()) {
      const b = body(c);
      this.positions.set(c, b);
      this.clouds.push(b);
      const before = old.get(c.note.path);
      if (before) {
        b.dx = before.x - c.x;
        b.dy = before.y - c.y;
      } else if (!reduced) {
        // Fan out from the center with a slight tangential velocity.
        const pull = 0.38 + (i % 5) * 0.055;
        b.dx = -c.x * pull + c.y * 0.14;
        b.dy = -c.y * pull - c.x * 0.14;
        b.vx = -c.y * 0.85;
        b.vy = c.x * 0.85;
      }
      for (const p of c.points) {
        const d = body(p, b);
        this.positions.set(p, d);
        const prior = old.get(p.node.id);
        if (prior && before) {
          d.dx = prior.x - before.x - (p.x - c.x);
          d.dy = prior.y - before.y - (p.y - c.y);
        } else if (!reduced && !before) {
          const x = p.x - c.x, y = p.y - c.y;
          d.dx = -0.8 * x + 0.19 * y;
          d.dy = -0.8 * y - 0.19 * x;
        }
      }
    }
    const connect = (a: Body, b: Body) => {
      if (a === b) return;
      const set = this.links.get(a) ?? new Set<Body>();
      set.add(b);
      this.links.set(a, set);
    };
    for (const { a, b } of layout.paths) {
      const l = this.positions.get(a)!, r = this.positions.get(b)!;
      connect(l, r); connect(r, l);
      if (l.parent !== r.parent) {
        connect(l.parent!, r.parent!); connect(r.parent!, l.parent!);
      }
    }
    this.active = this.entering || [...this.positions.values()].some(b => Math.abs(b.dx) + Math.abs(b.dy) > 0.01);
    this.project();
  }

  at(item: Movable) { return this.positions.get(item)!; }

  grab(item: Movable): void {
    this.release();
    const b = this.at(item);
    this.origin = { x: b.dx, y: b.dy };
    this.held = b;
    b.vx = b.vy = 0;
  }

  drag(dx: number, dy: number, reduced: boolean): void {
    const b = this.held;
    if (!b) return;
    b.dx = this.origin.x + dx;
    b.dy = this.origin.y + dy;
    this.confine(b);
    if (!reduced) {
      // Stretch only actual neighbors. Avoid an all-pairs simulation for large vaults.
      for (const p of this.links.get(b) ?? []) {
        const k = b.parent ? (b.parent === p.parent ? 0.32 : 0.13) : 0.19;
        p.tx = k * b.dx;
        p.ty = k * b.dy;
        this.confine(p, true);
      }
      const peers = b.parent && 'cloud' in b.home ? b.home.cloud.points : undefined;
      const repel = (p: Body) => {
        if (p === b) return;
        if (!this.links.get(b)?.has(p)) p.tx = p.ty = 0;
        const x = p.home.x + p.tx - b.home.x - b.dx, y = p.home.y + p.ty - b.home.y - b.dy;
        const reach = p.home.r + b.home.r + (peers ? 9 : 16);
        if (Math.abs(x) >= reach || Math.abs(y) >= reach) return;
        const distance = Math.hypot(x, y);
        if (distance >= reach) return;
        const shift = (reach - distance) * 0.92;
        p.tx += shift * (distance > 0.01 ? x / distance : 1);
        p.ty += shift * (distance > 0.01 ? y / distance : 0);
        this.confine(p, true);
      };
      if (peers) for (const other of peers) repel(this.at(other));
      else for (const other of this.clouds) repel(other);
      this.active = true;
    }
    this.project();
  }

  release(reduced = false): void {
    if (!this.held) return;
    this.held = undefined;
    for (const p of this.positions.values()) p.tx = p.ty = 0;
    this.active = true;
    if (reduced) this.finish();
  }

  private confine(b: Body, target = false): void {
    if (!b.parent) return;
    const c = b.parent.home, limit = c.r - b.home.r - 5;
    // Clamp the resting point too so a held dot cannot keep its neighbors pushing against the rim.
    const dx = target ? 'tx' : 'dx', dy = target ? 'ty' : 'dy';
    const x = b.home.x - c.x + b[dx], y = b.home.y - c.y + b[dy];
    const length = Math.hypot(x, y);
    if (length <= limit) return;
    b[dx] = x * limit / length - b.home.x + c.x;
    b[dy] = y * limit / length - b.home.y + c.y;
  }

  private project(): void {
    const f = this.entering ? 1 - 0.54 * Math.pow(Math.max(0, 1 - this.time / 0.42), 3) : 1;
    // Parents precede their children in the insertion order.
    for (const b of this.positions.values()) {
      b.x = b.home.x + b.dx + (b.parent?.dx ?? 0);
      b.y = b.home.y + b.dy + (b.parent?.dy ?? 0);
      b.r = b.home.r * f;
    }
  }

  private finish(): void {
    this.entering = this.active = false;
    for (const b of this.positions.values()) {
      if (b === this.held) continue;
      b.dx = b.dy = b.vx = b.vy = b.tx = b.ty = 0;
    }
    this.project();
  }

  /** Semi-implicit damped springs. No idle animation or catch-up after sleep. */
  step(seconds: number, reduced = false): void {
    if (!this.active) return;
    if (reduced) { this.finish(); return; }
    const dt = Math.max(0.001, Math.min(seconds, 0.05));
    const steps = Math.ceil(dt * 100), h = dt / steps;
    this.time += dt;
    let moving = this.entering && this.time < 0.42;
    for (const b of this.positions.values()) {
      if (b === this.held) continue;
      const stiffness = b.parent ? 168 : 112, damping = b.parent ? 18 : 15;
      for (let i = 0; i < steps; i++) {
        b.vx += ((b.tx - b.dx) * stiffness - b.vx * damping) * h;
        b.vy += ((b.ty - b.dy) * stiffness - b.vy * damping) * h;
        b.dx += b.vx * h;
        b.dy += b.vy * h;
      }
      if (b.parent) this.confine(b);
      if (Math.abs(b.vx) + Math.abs(b.vy) > 0.09 || (!this.held && Math.abs(b.dx) + Math.abs(b.dy) > 0.02)) moving = true;
    }
    if (!moving && !this.held) this.finish();
    else {
      this.active = moving;
      this.project();
    }
  }
}
