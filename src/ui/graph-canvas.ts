import type { Cloud, Dot, Layout, Strand } from '../core/graph-layout';
import { arrange } from '../core/graph-layout';
import type { Graph, GraphEdge, GraphNode } from '../core/graph';
import { t } from '../i18n';

interface Spot {
  x: number;
  y: number;
  r: number;
}
type Hit = { cloud: Cloud } | { dot: Dot } | { issue: number };
const clamp = (n: number, a: number, b: number) => Math.max(a, Math.min(b, n));
const alpha = (hex: string, value: number) =>
  hex +
  Math.round(clamp(value, 0, 1) * 255)
    .toString(16)
    .padStart(2, '0');
const dim = (hex: string) =>
  '#' +
  hex
    .slice(1)
    .match(/../g)!
    .map((c) =>
      Math.round(parseInt(c, 16) * 0.59)
        .toString(16)
        .padStart(2, '0')
    )
    .join('');
const section = (p: Dot) => p.node.kind === 'heading' || p.node.kind === 'note';
const connected = (p: Dot, l: Strand) => l.a === p || l.b === p;
export interface GraphFilters {
  density: number;
  external: boolean;
  numbered: boolean;
  headings: boolean;
  warnings: boolean;
}
export function enabled(edge: GraphEdge, filters: GraphFilters): boolean {
  return (
    (filters.external || edge.source.note === edge.target.note) &&
    (edge.target.kind === 'note' || edge.target.kind === 'heading' ? filters.headings : filters.numbered)
  );
}
interface Camera {
  x: number;
  y: number;
  k: number;
}
interface Bounds {
  w: number;
  h: number;
  cx: number;
  cy: number;
  left: number;
  right: number;
  bottom: number;
}
export class GraphCanvas {
  private win: Window;
  private ctx: CanvasRenderingContext2D;
  private observer: ResizeObserver;
  private abort = new AbortController();
  private frame?: number;
  private animation?: number;
  private width = 0;
  private height = 0;
  private view: Camera = { x: 0, y: 0, k: 1 };
  private base = 1;
  private layout?: Layout;
  private graph?: Graph;
  private areas: Array<{ pos: Spot; hit: Hit; width?: number }> = [];
  private over?: Hit;
  private touches = new Map<number, { x: number; y: number }>();
  private down?: { x: number; y: number; view: Camera; moved: boolean };
  private path?: string;
  private selected?: Dot;
  private covered = false;
  private closed = false;
  readonly filters: GraphFilters = { density: 55, external: true, numbered: true, headings: true, warnings: true };

  constructor(
    private canvas: HTMLCanvasElement,
    private tooltip: HTMLElement,
    private scaleLabel: HTMLElement,
    private show: (n?: GraphNode, issue?: number) => void
  ) {
    this.win = canvas.ownerDocument.defaultView!;
    this.ctx = canvas.getContext('2d')!;
    const { signal } = this.abort;
    canvas.addEventListener(
      'pointerdown',
      (e) => {
        if (e.button !== 0) return;
        this.stop();
        canvas.setPointerCapture(e.pointerId);
        this.touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
        this.down = { x: e.clientX, y: e.clientY, view: this.view, moved: this.touches.size > 1 };
        this.over = undefined;
        this.tooltip.hidden = true;
      },
      { signal }
    );
    canvas.addEventListener('pointermove', (e) => this.move(e), { signal });
    const end = (e: PointerEvent) => {
      const pressed = this.down;
      this.touches.delete(e.pointerId);
      if (!this.touches.size) this.down = undefined;
      if (!pressed || pressed.moved || e.type !== 'pointerup') return;
      const found = this.hit(e.offsetX, e.offsetY);
      if (found && 'issue' in found) this.show(undefined, found.issue);
      else if (found && 'dot' in found) this.show(found.dot.node);
      else if (found && 'cloud' in found) this.focus(found.cloud.note.path);
      else this.show();
    };
    canvas.addEventListener('pointerup', end, { signal });
    canvas.addEventListener('pointercancel', end, { signal });
    canvas.addEventListener('lostpointercapture', end, { signal });
    canvas.addEventListener(
      'pointerleave',
      () => {
        this.over = undefined;
        this.tooltip.hidden = true;
        this.draw();
      },
      { signal }
    );
    canvas.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        e.stopPropagation();
        this.zoom(Math.exp(-clamp(e.deltaY, -170, 170) * 0.0026), e.offsetX, e.offsetY);
      },
      { signal, passive: false }
    );
    canvas.addEventListener(
      'keydown',
      (e) => {
        const step = e.shiftKey ? 110 : 42;
        if (e.key === '+' || e.key === '=') this.zoom(1.26);
        else if (e.key === '-') this.zoom(0.79);
        else if (e.key === '0') this.focus();
        else if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) {
          this.stop();
          const v = this.view;
          this.view = {
            k: v.k,
            x: v.x + (e.key === 'ArrowRight' ? step : e.key === 'ArrowLeft' ? -step : 0) / v.k,
            y: v.y + (e.key === 'ArrowDown' ? step : e.key === 'ArrowUp' ? -step : 0) / v.k
          };
          this.draw();
        } else return;
        e.preventDefault();
        e.stopPropagation();
      },
      { signal }
    );
    this.observer = new ResizeObserver(() => this.resize());
    this.observer.observe(canvas);
    this.resize();
  }

  set(graph: Graph, root: string, same: boolean): void {
    const keep = same && this.graph?.notes.length === graph.notes.length && !this.covered;
    this.graph = graph;
    this.layout = arrange(graph, root, this.width / Math.max(1, this.height));
    this.over = undefined;
    this.selected = undefined;
    this.covered = false;
    this.tooltip.hidden = true;
    if (!same) this.path = undefined;
    if (keep) this.draw();
    else this.fit(false);
  }
  private resize(): void {
    const { clientWidth: w, clientHeight: h } = this.canvas;
    if (!w || !h || this.closed) return;
    const dpr = clamp(this.win.devicePixelRatio || 1, 1, 2.5);
    this.canvas.width = Math.round(w * dpr);
    this.canvas.height = Math.round(h * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.width = w;
    this.height = h;
    this.fit(false);
  }
  private bounds(): Bounds {
    const w = this.width,
      h = this.height;
    const right = w - 12 - (this.covered && w >= 670 ? 310 : 0);
    const bottom = h - 53 - (this.covered && w < 670 ? Math.min(270, h * 0.4) : 0);
    return { w, h, cx: (12 + right) / 2, cy: (48 + bottom) / 2, left: 12, right, bottom };
  }
  private fit(animate: boolean): void {
    const clouds = this.layout?.clouds;
    if (!clouds?.length || !this.width) {
      this.draw();
      return;
    }
    const box = this.bounds(),
      w = Math.max(96, box.right - 22),
      h = Math.max(90, box.bottom - 62);
    let left = Infinity,
      right = -Infinity,
      top = Infinity,
      bottom = -Infinity;
    for (const c of clouds) {
      left = Math.min(left, c.x - c.r);
      right = Math.max(right, c.x + c.r);
      top = Math.min(top, c.y - c.r);
      bottom = Math.max(bottom, c.y + c.r);
    }
    this.base = Math.min(w / (right - left), h / (bottom - top));
    const c = clouds.find((d) => d.note.path === this.path);
    const k = c ? Math.min(w, h) / (2.06 * c.r) : this.base;
    const next = {
      x: (c?.x ?? (left + right) / 2) + (box.w / 2 - box.cx) / k,
      y: (c?.y ?? (top + bottom) / 2) + (box.h / 2 - box.cy) / k,
      k
    };
    this.go(next, animate);
  }
  private stop(): void {
    if (this.animation !== undefined) this.win.cancelAnimationFrame(this.animation);
    this.animation = undefined;
    this.over = undefined;
    this.tooltip.hidden = true;
  }
  private go(dest: Camera, animate: boolean): void {
    this.stop();
    if (!animate || this.win.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      this.view = dest;
      this.draw();
      return;
    }
    const start = this.view,
      begin = this.win.performance.now();
    const tick = (now: number) => {
      const v = clamp((now - begin) / 350, 0, 1),
        p = v * v * (3 - 2 * v);
      this.view = {
        x: start.x + (dest.x - start.x) * p,
        y: start.y + (dest.y - start.y) * p,
        k: start.k * Math.pow(dest.k / start.k, p)
      };
      this.draw();
      this.animation = v < 1 ? this.win.requestAnimationFrame(tick) : undefined;
    };
    this.animation = this.win.requestAnimationFrame(tick);
  }
  focus(path?: string): void {
    this.show();
    this.path = path;
    this.fit(true);
  }
  select(n?: GraphNode, covered = false): void {
    this.covered = covered;
    this.selected = n ? this.layout?.dots.get(n) : undefined;
    if (n) this.path = n.note.path;
    this.fit(true);
  }
  zoom(by: number, x = this.width / 2, y = this.height / 2): void {
    this.stop();
    const p = this.view,
      k = clamp(p.k * by, this.base * 0.45, Math.max(8, this.base * 12));
    this.view = {
      x: p.x + (x - this.width / 2) * (1 / p.k - 1 / k),
      y: p.y + (y - this.height / 2) * (1 / p.k - 1 / k),
      k
    };
    this.draw();
  }
  private hit(x: number, y: number): Hit | undefined {
    for (let i = this.areas.length - 1; i >= 0; i--) {
      const { pos, hit, width } = this.areas[i];
      if (
        width ? Math.abs(x - pos.x) <= width / 2 && Math.abs(y - pos.y) < 13 : Math.hypot(x - pos.x, y - pos.y) <= pos.r
      )
        return hit;
    }
  }
  private move(e: PointerEvent): void {
    if (this.down && this.touches.has(e.pointerId)) {
      const d = this.down;
      if (this.touches.size > 1) {
        const a = this.touches.get(e.pointerId)!,
          b = [...this.touches.values()].find((p) => p !== a)!;
        const r = this.canvas.getBoundingClientRect();
        this.zoom(
          Math.hypot(e.clientX - b.x, e.clientY - b.y) / Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)),
          (e.clientX + b.x) / 2 - r.left,
          (e.clientY + b.y) / 2 - r.top
        );
        this.touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
        this.down = { x: NaN, y: NaN, view: this.view, moved: true };
        return;
      }
      const dx = e.clientX - d.x,
        dy = e.clientY - d.y;
      if (!Number.isFinite(dx) || (!d.moved && Math.hypot(dx, dy) < 5)) return;
      d.moved = true;
      this.view = { x: d.view.x - dx / d.view.k, y: d.view.y - dy / d.view.k, k: d.view.k };
      this.draw();
      return;
    }
    if (e.pointerType === 'touch' || this.animation !== undefined) return;
    const hit = this.hit(e.offsetX, e.offsetY);
    this.canvas.toggleClass('is-hovering', !!hit);
    this.over = hit;
    this.tooltip.hidden = !hit;
    if (hit) {
      this.tooltip.textContent =
        'issue' in hit
          ? t('待核对', 'Needs review')
          : 'cloud' in hit
            ? hit.cloud.note.title
            : hit.dot.node.title +
              ' · ' +
              t('被引用 ', 'Cited ') +
              hit.dot.node.incoming.reduce((s, l) => s + l.hits.length, 0) +
              t(' 次', ' times');
      this.tooltip.setCssProps({
        '--rb-x': Math.max(5, Math.min(this.width - this.tooltip.offsetWidth - 10, e.offsetX + 13)) + 'px',
        '--rb-y': Math.max(6, e.offsetY - 38) + 'px'
      });
    }
    this.draw();
  }
  draw(): void {
    if (this.closed || this.frame !== undefined) return;
    this.frame = this.win.requestAnimationFrame(() => {
      this.frame = undefined;
      this.paint();
    });
  }
  destroy(): void {
    this.closed = true;
    this.abort.abort();
    this.observer.disconnect();
    this.stop();
    if (this.frame !== undefined) this.win.cancelAnimationFrame(this.frame);
    this.layout = undefined;
    this.graph = undefined;
    this.areas = [];
  }
  private paint(): void {
    const g = this.ctx,
      { w, h, right, bottom } = this.bounds(),
      { k } = this.view;
    this.areas = [];
    g.clearRect(0, 0, w, h);
    if (!this.layout || !this.graph || !w || !h) return;
    const { clouds, dots, paths } = this.layout;
    const dark = this.canvas.ownerDocument.body.classList.contains('theme-dark');
    const ink = dark ? '#e5e2f6' : '#272036',
      bg = dark ? '#17171e' : '#f9f9fc';
    const accent = (c: Cloud) => (dark ? c.color : dim(c.color));
    const selected = this.selected ?? (this.over && 'dot' in this.over ? this.over.dot : undefined);
    const highlight = !selected && this.over && 'cloud' in this.over ? this.over.cloud : undefined;
    const scale = clamp(Math.pow(k, 0.55), 0.55, 1.7);
    const point = (p: Spot, r: number): Spot => ({
      x: w / 2 + (p.x - this.view.x) * k,
      y: h / 2 + (p.y - this.view.y) * k,
      r
    });
    const visible = (p: Spot) => p.x + p.r >= 0 && p.x - p.r <= w && p.y + p.r >= 0 && p.y - p.r <= h;
    const circle = (p: Spot, c: string | CanvasGradient, stroke?: string, line = 1) => {
      g.beginPath();
      g.arc(p.x, p.y, p.r, 0, Math.PI * 2);
      g.fillStyle = c;
      g.fill();
      if (stroke) {
        g.lineWidth = line;
        g.strokeStyle = stroke;
        g.stroke();
      }
    };
    const glow = (p: Spot, col: string, a: number) => {
      const gradient = g.createRadialGradient(p.x, p.y, 0, p.x, p.y, p.r);
      gradient.addColorStop(0, alpha(col, a));
      gradient.addColorStop(1, alpha(col, 0));
      circle(p, gradient);
    };
    this.scaleLabel.textContent = Math.round((k / this.base) * 100) + '%';
    const active = new Set<Dot>(),
      lit = new Set<Dot>(),
      sizes = new Map<Cloud, Spot>(),
      points = new Map<Dot, Spot>();
    for (const cloud of clouds) {
      const pos = point(cloud, cloud.r * k);
      sizes.set(cloud, pos);
      if (!visible(pos)) continue;
      const hot = cloud === highlight || cloud === selected?.cloud;
      const col = cloud.color;
      glow({ ...pos, r: pos.r * 1.28 }, col, hot ? 0.14 : 0.07);
      circle(pos, alpha(col, hot ? 0.14 : 0.083), alpha(col, hot ? 0.77 : 0.39), hot ? 1.45 : 0.92);
      this.areas.push({ hit: { cloud }, pos });
    }
    const resolve = (p: Dot) => {
      let pos = points.get(p);
      if (!pos) {
        pos = point(p, Math.min(p.r * scale, Math.max(1.15, p.cloud.r * k * 0.105)));
        points.set(p, pos);
      }
      return pos;
    };
    const hotEdges: Strand[] = [];
    const line = (strand: Strand, hot: boolean) => {
      const { a, b, edge } = strand,
        A = resolve(a),
        B = resolve(b),
        external = a.cloud !== b.cloud;
      if (Math.max(A.x, B.x) < 0 || Math.min(A.x, B.x) > w || Math.max(A.y, B.y) < 0 || Math.min(A.y, B.y) > h) return;
      const color = hot
        ? b === selected
          ? '#b398fa'
          : '#52bdaa'
        : external
          ? dark
            ? '#b8b6d6'
            : '#66628a'
          : accent(a.cloud);
      const fade = hot ? 0.95 : selected ? 0.064 : highlight && highlight !== a.cloud ? 0.088 : external ? 0.255 : 0.35;
      g.lineWidth = (hot ? 1.65 : 0.87) + Math.min(2, Math.log2(edge.hits.length) * 0.36);
      g.strokeStyle = alpha(!dark && hot ? dim(color) : color, fade);
      g.beginPath();
      g.moveTo(A.x, A.y);
      if (a === b) g.arc(A.x + A.r, A.y - A.r, A.r * 0.92, 0, Math.PI * 2);
      else g.lineTo(B.x, B.y);
      g.stroke();
      if (hot && selected && Math.hypot(A.x - B.x, A.y - B.y) > 32) {
        const ang = Math.atan2(B.y - A.y, B.x - A.x),
          x = B.x - Math.cos(ang) * (B.r + 4),
          y = B.y - Math.sin(ang) * (B.r + 4);
        g.fillStyle = g.strokeStyle;
        g.beginPath();
        g.moveTo(x, y);
        g.lineTo(x - 7 * Math.cos(ang - 0.4), y - 7 * Math.sin(ang - 0.4));
        g.lineTo(x - 7 * Math.cos(ang + 0.4), y - 7 * Math.sin(ang + 0.4));
        g.fill();
      }
    };
    for (const strand of paths) {
      const { a, b, edge, score } = strand;
      if (!enabled(edge, this.filters)) continue;
      const hot = selected
        ? connected(selected, strand)
        : highlight && a.cloud !== b.cloud && (highlight === a.cloud || highlight === b.cloud);
      // Reveal all direct connections on selection, even in a dense chapter.
      const size = sizes.get(a.cloud)!.r,
        importance = score + this.filters.density * 0.008 + (size > 210 ? 0.16 : 0);
      if (
        !hot &&
        !strand.bridge &&
        (paths.length > 24 || this.filters.density < 50) &&
        this.filters.density < 100 &&
        (importance < 0.59 || (a.cloud.points.length > 180 && size < 280 && importance < 0.92))
      )
        continue;
      active.add(a);
      active.add(b);
      if (hot) {
        hotEdges.push(strand);
        lit.add(a);
        lit.add(b);
      } else line(strand, false);
    }
    for (const strand of hotEdges) line(strand, true);
    const marks: Dot[] = [];
    for (const p of dots.values()) {
      const primary = p === selected,
        bright = lit.has(p) || primary,
        hub = section(p),
        radius = sizes.get(p.cloud)!.r;
      if (!bright && !hub && !active.has(p)) continue;
      const pos = resolve(p);
      if (!visible(pos)) continue;
      const muted = (!!selected && !bright) || (highlight && highlight !== p.cloud && !bright);
      const color = accent(p.cloud),
        alphaLevel = muted ? 0.34 : 0.94;
      if ((hub || primary) && !muted && pos.r > 3)
        glow({ ...pos, r: pos.r * 2.8 }, p.cloud.color, primary ? 0.79 : 0.31);
      if (hub && pos.r >= 3) {
        circle(pos, bg, alpha(color, alphaLevel), Math.min(2, pos.r * 0.21));
        circle({ ...pos, r: pos.r * 0.64 }, alpha(color, alphaLevel));
      } else circle(pos, alpha(bright ? ink : color, alphaLevel));
      if (primary) circle({ ...pos, r: pos.r + 4 }, 'transparent', ink, 1.5);
      const sparse = dots.size <= 28 && radius >= 185;
      const near =
        sparse ||
        (radius > Math.min(210, Math.min(w, h) * 0.39) && k > this.base * 1.12) ||
        this.path === p.cloud.note.path ||
        clouds.length === 1;
      if (near || primary) this.areas.push({ hit: { dot: p }, pos: { ...pos, r: Math.max(6, pos.r + 3) } });
      if (primary || (near && !muted && ((!!selected && bright) || sparse || hub || p.rank >= 8 || radius > 480)))
        marks.push(p);
    }
    const warnings: Spot[] = [];
    if (this.filters.warnings) {
      const seen = new Set<GraphNode>();
      this.graph.issues.forEach((issue, i) => {
        if (seen.has(issue.source)) return;
        seen.add(issue.source);
        const p = dots.get(issue.source);
        if (!p) return;
        const q = resolve(p),
          pos = { x: q.x + q.r + 5, y: q.y - q.r - 3, r: 4.3 };
        if (!visible(pos)) return;
        warnings.push(pos);
        circle(pos, bg, dark ? '#f4ac48' : '#ab5c0a', 1.8);
        this.areas.push({ hit: { issue: i }, pos: { ...pos, r: 7 } });
      });
    }
    const occupied: Array<{ x: number; y: number; r: number }> = [];
    const label = (
      text: string,
      x: number,
      y: number,
      color: string,
      size: number,
      badge = false,
      force = false,
      hit?: Hit
    ) => {
      if (y < 46 || y > h - 46 || x < 5 || x > w - 5) return false;
      g.font = (badge ? '600 ' : '500 ') + size + 'px "Segoe UI", sans-serif';
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      const max = Math.min(w * 0.54, 195);
      if (g.measureText(text).width > max) {
        text = text.slice(0, 28);
        while (text.length > 1 && g.measureText(text + '…').width > max) text = text.slice(0, -1);
        text += '…';
      }
      const r = g.measureText(text).width / 2 + 7;
      if (warnings.some((o) => Math.abs(y - o.y) < 18 && Math.abs(x - o.x) < r + 7)) return false;
      if (
        !force &&
        (x - r < 1 || x + r > w || occupied.some((o) => Math.abs(y - o.y) < 21 && Math.abs(x - o.x) < r + o.r))
      )
        return false;
      occupied.push({ x, y, r });
      if (badge) {
        g.fillStyle = alpha(bg, 0.92);
        g.beginPath();
        if (typeof g.roundRect === 'function') g.roundRect(x - r, y - 11, 2 * r, 22, 6);
        else g.rect(x - r, y - 11, 2 * r, 22);
        g.fill();
      } else {
        g.lineJoin = 'round';
        g.lineWidth = 4;
        g.strokeStyle = alpha(bg, 0.96);
        g.strokeText(text, x, y);
      }
      g.fillStyle = color;
      g.fillText(text, x, y);
      if (hit) this.areas.push({ hit, pos: { x, y, r: 12 }, width: r * 2 });
      return true;
    };
    if (selected && this.animation === undefined) {
      const origin = resolve(selected),
        seen = new Set<Cloud>();
      for (const l of hotEdges) {
        const dot = l.a === selected ? l.b : l.a,
          p = resolve(dot),
          cloud = dot.cloud;
        if (
          cloud === selected.cloud ||
          seen.has(cloud) ||
          seen.size >= 6 ||
          (p.x > 14 && p.x < right - 8 && p.y > 55 && p.y < bottom)
        )
          continue;
        const dx = p.x - origin.x,
          dy = p.y - origin.y;
        const ratio = Math.min(
          1,
          ((dx < 0 ? 78 : right - 75) - origin.x) / (dx || 0.001),
          ((dy < 0 ? 64 : bottom) - origin.y) / (dy || 0.001)
        );
        if (ratio <= 0) continue;
        const x = clamp(origin.x + dx * ratio, 72, right - 72),
          y = clamp(origin.y + dy * ratio, 67, bottom);
        const dir = ['→', '↘', '↓', '↙', '←', '↖', '↑', '↗'][(Math.round((Math.atan2(dy, dx) * 4) / Math.PI) + 8) % 8];
        for (const shift of [0, 23, -23])
          if (label(dir + ' ' + cloud.note.title, x, y + shift, accent(cloud), 12, true, false, { cloud })) {
            seen.add(cloud);
            break;
          }
      }
    }
    for (const c of clouds) {
      const p = sizes.get(c)!;
      if (p.r <= 25 || !visible(p)) continue;
      const y = p.y - p.r;
      // Keep the title clear of the first node and of any review marker beside it.
      const crowded = c.points.some((d) => {
        const q = points.get(d);
        return q && q.y - q.r < y + 26 && Math.abs(q.x - p.x) < 42;
      });
      const choices = crowded ? [y - 11, y + 13, p.y + p.r - 13] : [y + 13, y - 11, p.y + p.r - 13];
      for (const top of choices)
        if (label(c.note.title, p.x, top, accent(c), p.r < 96 ? 12 : 14, true, false, { cloud: c })) break;
    }
    marks.sort((a, b) => Number(b === selected) - Number(a === selected) || b.rank - a.rank);
    for (const p of marks) {
      if (occupied.length > 100) break;
      const loc = resolve(p);
      for (const sign of [1, -1])
        if (
          label(p.node.title, loc.x, loc.y + sign * (loc.r + 12), ink, section(p) ? 13 : 12, false, p === selected, {
            dot: p
          })
        )
          break;
    }
  }
}
