import { Component, MarkdownRenderer, type App } from 'obsidian';
import { contextMarkdown, contextPage } from '../core/context';
import type { DocumentIndex, Span } from '../core/model';

type Direction = 'before' | 'after';
interface Page { span: Span; el: HTMLElement; component?: Component; target: boolean }
interface Anchor { el: HTMLElement; top: number; scroll: number }
interface SelectionSnapshot { anchor: Node | null; anchorOffset: number; focus: Node | null; focusOffset: number }
interface Grab {
  id: number; x: number; y: number; scroll: number;
  mode: 'pending' | 'grab' | 'select'; text: boolean; selection?: SelectionSnapshot;
}
const owners = new WeakMap<HTMLElement, ContextReader>();

/** Renderers may register cleanup after their promise was abandoned. Such work
 * belongs to the retired page and must never outlive its reading window. */
class PageComponent extends Component {
  private retired = false;
  retire(): void { this.retired = true; this.unload(); }
  register(cleanup: () => unknown): void { if (this.retired) cleanup(); else super.register(cleanup); }
  addChild<T extends Component>(child: T): T {
    if (this.retired) { child.unload(); return child; }
    return super.addChild(child);
  }
}

/** A bounded, bidirectional reading window around an already rendered target.
 * Source offsets, rather than a giant DOM or estimated spacers, connect pages. */
export class ContextReader {
  private readonly abort = new AbortController();
  private readonly win: Window;
  private readonly targetPage: Page;
  private readonly parent: HTMLElement | null;
  private readonly originalTabIndex: string | null;
  private readonly pending = new Set<Page>();
  private readonly failed = new Set<string>();
  private pages: Page[] = [];
  private observer?: ResizeObserver;
  private anchor?: Anchor;
  private grab?: Grab;
  private frame?: number;
  private loading = false;
  private started = false;
  private disposed = false;
  private interacted = false;
  private preference: Direction = 'after';
  private previousScroll = 0;
  private suppressClickUntil = 0;
  private deferred?: { key: string; scroll: number; width: number; height: number };
  private edgeIntent?: Direction;
  private touchIntent?: { id: number; x: number; y: number; used: boolean };

  constructor(private app: App, private viewport: HTMLElement, private targetEl: HTMLElement,
    private index: DocumentIndex, target: Span, private path: string) {
    this.win = viewport.ownerDocument.defaultView!;
    this.parent = viewport.parentElement;
    this.originalTabIndex = viewport.getAttribute('tabindex');
    const el = viewport.ownerDocument.createElement('div');
    el.className = 'reflo-context-target';
    this.targetPage = { el, target: true, span: { from: target.from, to: target.to } };
    this.describe(this.targetPage);
  }

  async open(): Promise<void> {
    if (this.disposed || this.started) return;
    this.started = true;
    owners.get(this.viewport)?.destroy();
    owners.set(this.viewport, this);
    this.viewport.replaceChildren();
    this.viewport.classList.add('is-reader');
    if (this.originalTabIndex === null) this.viewport.tabIndex = 0;
    this.viewport.hidden = false;
    this.targetPage.el.appendChild(this.targetEl);
    this.viewport.appendChild(this.targetPage.el);
    this.pages = [this.targetPage];
    this.describeRange();
    this.listen();
    this.loading = true; this.busy();
    this.rememberAnchor();
    try {
      await this.extend('before');
      if (this.disposed) return;
      await this.extend('after');
      if (this.disposed) return;
      if (!this.interacted && this.viewport.clientHeight) {
        const focus = this.targetEl.querySelector<HTMLElement>('.reflo-math-focus') ?? this.targetPage.el;
        const distance = focus.getBoundingClientRect().top - this.viewport.getBoundingClientRect().top;
        this.scrollBy(distance - Math.min(80, this.viewport.clientHeight / 4));
      }
      this.rememberAnchor();
    } catch (error) {
      this.destroy();
      throw error;
    } finally {
      this.loading = false; this.busy();
    }
    this.schedule();
  }

  private listen(): void {
    const signal = this.abort.signal;
    this.viewport.addEventListener('scroll', () => {
      const current = this.viewport.scrollTop;
      if (current !== this.previousScroll) {
        this.preference = current < this.previousScroll ? 'before' : 'after';
        // A native scrollbar drag can reach an edge without a wheel or key event.
        if (this.atEdge(this.preference)) this.edgeIntent = this.preference;
      }
      this.previousScroll = current;
      this.rememberAnchor(); this.schedule();
    }, { passive: true, signal });
    this.viewport.addEventListener('wheel', event => {
      this.interacted = true;
      if (event.deltaY && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey) this.intent(event.deltaY < 0 ? 'before' : 'after');
      this.schedule();
    }, { passive: true, signal });
    this.viewport.addEventListener('touchstart', event => {
      this.interacted = true;
      const touch = event.touches[0];
      this.touchIntent = event.touches.length === 1 ? { id: touch.identifier, x: touch.clientX, y: touch.clientY, used: false } : undefined;
    }, { passive: true, signal });
    this.viewport.addEventListener('touchmove', event => {
      const start = this.touchIntent;
      const touch = [...event.touches].find(touch => touch.identifier === start?.id);
      if (!start || !touch || event.touches.length !== 1) { this.touchIntent = undefined; return; }
      const dy = touch.clientY - start.y;
      if (!start.used && Math.abs(dy) > 8 && Math.abs(dy) > Math.abs(touch.clientX - start.x)) {
        start.used = true; this.intent(dy > 0 ? 'before' : 'after');
      }
    }, { passive: true, signal });
    for (const type of ['touchend', 'touchcancel']) this.viewport.addEventListener(type, () => { this.touchIntent = undefined; }, { passive: true, signal });
    this.viewport.addEventListener('keydown', event => {
      this.interacted = true;
      if (event.altKey || event.ctrlKey || event.metaKey || (event.target instanceof Element
        && event.target.closest('a, button, input, textarea, select, [contenteditable="true"]'))) return;
      if (['ArrowUp', 'PageUp', 'Home'].includes(event.key) || (event.key === ' ' && event.shiftKey)) this.intent('before');
      else if (['ArrowDown', 'PageDown', 'End', ' '].includes(event.key)) this.intent('after');
    }, { signal });
    this.viewport.addEventListener('pointerdown', event => this.startGrab(event), { signal });
    this.viewport.addEventListener('pointermove', event => this.moveGrab(event), { signal });
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
      this.viewport.addEventListener(type, () => this.endGrab(), { signal });
    }
    this.viewport.addEventListener('click', event => {
      if (event.detail > 0 && performance.now() < this.suppressClickUntil) {
        event.preventDefault(); event.stopImmediatePropagation();
      }
    }, { capture: true, signal });
    this.viewport.addEventListener('dragstart', event => {
      if (this.grab && (!this.grab.text || this.grab.mode === 'grab')) event.preventDefault();
    }, { signal });
    this.viewport.addEventListener('selectstart', event => {
      if (this.grab?.mode === 'grab') event.preventDefault();
    }, { signal });
    if (typeof ResizeObserver !== 'undefined') {
      this.observer = new ResizeObserver(() => {
        if (this.disposed || !this.viewport.clientHeight) return;
        // Image/embedded-content sizes can settle after MarkdownRenderer resolves.
        // Retain the first visible block's offset unless the user has scrolled.
        if (this.anchor?.el.parentElement && this.viewport.contains(this.anchor.el)
          && Math.abs(this.viewport.scrollTop - this.anchor.scroll) < 1) {
          const top = this.anchor.el.getBoundingClientRect().top - this.viewport.getBoundingClientRect().top;
          this.scrollBy(top - this.anchor.top);
        }
        this.rememberAnchor(); this.schedule();
      });
      this.observer.observe(this.viewport);
      this.observer.observe(this.targetPage.el);
    }
  }

  private next(direction: Direction): Span | 'target' | undefined {
    const page = direction === 'before' ? this.pages[0] : this.pages.at(-1);
    if (!page) return;
    const edge = direction === 'before' ? page.span.from : page.span.to;
    const target = this.targetPage.span;
    if (!this.pages.includes(this.targetPage)) {
      if (direction === 'before' && edge === target.to) return 'target';
      if (direction === 'after' && edge === target.from) return 'target';
    }
    const span = contextPage(this.index, edge, direction);
    if (!span) return;
    if (direction === 'before' && edge > target.to && span.from < target.to) {
      return span.to <= target.to ? 'target' : { from: target.to, to: span.to };
    }
    if (direction === 'after' && edge < target.from && span.to > target.from) {
      return span.from >= target.from ? 'target' : { from: span.from, to: target.from };
    }
    // Some unrenderable fragments are intentionally skipped by the block reader.
    // Crossing such a gap must still restore the original target, never duplicate it.
    if (!this.pages.includes(this.targetPage) && span.from < target.to && span.to > target.from) return 'target';
    return span;
  }

  private async extend(direction: Direction, advanceWindow = false): Promise<boolean> {
    const span = this.next(direction);
    if (!span || this.disposed) return false;
    const boundary = direction === 'before' ? this.pages[0].span.from : this.pages.at(-1)!.span.to;
    const key = `${direction}:${boundary}`;
    if (this.failed.has(key)) return false;
    let page: Page;
    if (span === 'target') page = this.targetPage;
    else {
      if (span.to <= span.from) return false;
      const el = this.viewport.ownerDocument.createElement('div');
      el.className = 'reflo-context-page';
      const component = new PageComponent(); component.load();
      page = { el, component, span, target: false };
      this.describe(page); this.pending.add(page);
      try {
        await MarkdownRenderer.render(this.app, contextMarkdown(this.index, span), el, this.path, component);
      } catch (error) {
        this.pending.delete(page); this.release(page);
        this.failed.add(key);
        throw error;
      }
      this.pending.delete(page);
      if (this.disposed) { this.release(page); return false; }
    }
    // Rendering may have yielded while the reader scrolled away or reversed.
    const slide = advanceWindow && this.preference === direction && this.atEdge(direction);
    const anchor = this.captureAnchor();
    if (direction === 'before') { this.pages.unshift(page); this.viewport.prepend(page.el); }
    else { this.pages.push(page); this.viewport.appendChild(page.el); }
    this.observer?.observe(page.el);
    this.restoreAnchor(anchor);
    this.trim(direction, slide);
    this.describeRange();
    this.rememberAnchor();
    const retained = this.pages.includes(page);
    if (!retained) this.deferred = { key, scroll: this.viewport.scrollTop, width: this.viewport.clientWidth, height: this.viewport.clientHeight };
    return retained;
  }

  private trim(direction: Direction, advanceWindow: boolean): void {
    while (this.pages.filter(page => !page.target).length > 7) {
      const box = this.viewport.getBoundingClientRect();
      const first = this.pages[0], last = this.pages.at(-1)!;
      const firstOffscreen = first.el.getBoundingClientRect().bottom <= box.top + 1;
      const lastOffscreen = last.el.getBoundingClientRect().top >= box.bottom - 1;
      // Usually trim opposite the reading direction. If the reader reversed
      // while rendering, discard the other offscreen edge instead.
      const removeFirst = advanceWindow ? direction === 'after' : firstOffscreen && (!lastOffscreen || direction === 'after');
      const removed = removeFirst ? this.pages.shift()! : this.pages.pop()!;
      const anchor = this.captureAnchor();
      this.observer?.unobserve(removed.el);
      if (removed.target) removed.el.remove();
      else this.release(removed);
      this.restoreAnchor(anchor);
    }
  }

  private schedule(): void {
    if (this.disposed || owners.get(this.viewport) !== this || this.loading || this.frame !== undefined) return;
    this.frame = this.win.requestAnimationFrame(() => {
      this.frame = undefined;
      void this.fill();
    });
    this.busy();
  }
  private async fill(): Promise<void> {
    if (this.disposed || this.loading || !this.viewport.isConnected || !this.viewport.clientHeight) { this.busy(); return; }
    const threshold = Math.min(240, this.viewport.clientHeight / 2);
    const near = (direction: Direction) => direction === 'before' ? this.viewport.scrollTop < threshold
      : this.viewport.scrollHeight - this.viewport.clientHeight - this.viewport.scrollTop < threshold;
    const atCap = this.pages.filter(page => !page.target).length >= 7;
    const requested = this.edgeIntent;
    this.edgeIntent = undefined;
    const advanceWindow = atCap && requested !== undefined && this.atEdge(requested);
    // At the physical edge, the opposite page can still be partly visible.
    // A deliberate scroll may retire it. Background prefetch must not do so.
    const directions: Direction[] = [];
    if (advanceWindow) {
      directions.push(requested);
    } else if (!atCap || !near('before') || !near('after')) {
      // When both edges are near, prefetching alternately can swap the same
      // two pages on each frame while the user is standing still.
      directions.push(this.preference, this.preference === 'before' ? 'after' : 'before');
    }
    const direction = directions.find(value => near(value) && !this.failed.has(this.edgeKey(value))
      && (advanceWindow || !this.isDeferred(this.edgeKey(value))) && this.next(value));
    if (!direction) { this.busy(); return; }
    this.loading = true; this.busy();
    let changed = false;
    try { changed = await this.extend(direction, advanceWindow); }
    catch (error) {
      if (!this.disposed) {
        console.error('Reference Buoys: context page rendering failed', error);
        if (!this.viewport.querySelector('.reflo-context-error')) {
          const notice = this.viewport.ownerDocument.createElement('p');
          notice.className = 'reflo-context-error'; notice.setAttribute('role', 'status');
          notice.textContent = '上下文加载失败，请收起后重新展开。'; this.viewport.appendChild(notice);
        }
      }
    } finally { this.loading = false; this.busy(); }
    if (changed || this.edgeIntent) this.schedule();
  }

  private captureAnchor(): Anchor | undefined {
    const top = this.viewport.getBoundingClientRect().top;
    const page = this.pages.find(page => page.el.getBoundingClientRect().bottom > top + 1) ?? this.pages.at(-1);
    if (!page) return;
    let el = page.el;
    // Anchor a visible block inside the page, so an image in an earlier block
    // of that same page can grow without pushing the reader's line away.
    for (let depth = 0; depth < 4 && !el.matches('p, h1, h2, h3, h4, h5, h6, pre, table, ul, ol, blockquote, img, mjx-container'); depth++) {
      const child = [...el.children].find(child => child instanceof HTMLElement
        && child.getBoundingClientRect().height > 0 && child.getBoundingClientRect().bottom > top + 1);
      if (!(child instanceof HTMLElement)) break;
      el = child;
    }
    return { el, top: el.getBoundingClientRect().top - top, scroll: this.viewport.scrollTop };
  }
  private restoreAnchor(anchor?: Anchor): void {
    if (anchor && this.viewport.contains(anchor.el)) {
      this.scrollBy(anchor.el.getBoundingClientRect().top - this.viewport.getBoundingClientRect().top - anchor.top);
    }
  }
  private rememberAnchor(): void { this.anchor = this.captureAnchor(); this.previousScroll = this.viewport.scrollTop; }
  private scrollBy(delta: number): void {
    if (Math.abs(delta) < .5) return;
    const before = this.viewport.scrollTop;
    this.viewport.scrollTop += delta;
    if (this.grab) this.grab.scroll += this.viewport.scrollTop - before;
  }
  private describe(page: Page): void { page.el.dataset.from = String(page.span.from); page.el.dataset.to = String(page.span.to); }
  private describeRange(): void {
    this.viewport.dataset.contextFrom = String(this.pages[0]?.span.from ?? this.targetPage.span.from);
    this.viewport.dataset.contextTo = String(this.pages.at(-1)?.span.to ?? this.targetPage.span.to);
  }
  private busy(): void {
    if (owners.get(this.viewport) !== this) return;
    const value = !this.disposed && (this.loading || this.frame !== undefined) ? 'true' : 'false';
    this.viewport.setAttribute('aria-busy', value); this.viewport.dataset.contextLoading = value;
  }
  private release(page: Page): void {
    if (page.component instanceof PageComponent) page.component.retire();
    else page.component?.unload();
    page.el.replaceChildren(); page.el.remove();
  }
  private edgeKey(direction: Direction): string {
    return `${direction}:${direction === 'before' ? this.pages[0].span.from : this.pages.at(-1)!.span.to}`;
  }
  private isDeferred(key: string): boolean {
    return this.deferred?.key === key && Math.abs(this.deferred.scroll - this.viewport.scrollTop) < 1
      && this.deferred.width === this.viewport.clientWidth && this.deferred.height === this.viewport.clientHeight;
  }
  private atEdge(direction: Direction): boolean {
    const { scrollTop, scrollHeight, clientHeight } = this.viewport;
    return direction === 'before' ? scrollTop <= 1 : scrollHeight - clientHeight - scrollTop <= 1;
  }
  private intent(direction: Direction): void {
    this.preference = direction;
    this.edgeIntent = direction;
    this.schedule();
  }

  private startGrab(event: PointerEvent): void {
    this.interacted = true;
    if (event.pointerType !== 'mouse' || event.button !== 0 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const box = this.viewport.getBoundingClientRect();
    const left = box.left + this.viewport.clientLeft, top = box.top + this.viewport.clientTop;
    // Leave both native scrollbar gutters entirely to the browser.
    if (event.clientX < left || event.clientX >= left + this.viewport.clientWidth
      || event.clientY < top || event.clientY >= top + this.viewport.clientHeight) return;
    const element = event.target instanceof Element ? event.target : undefined;
    if (!element || element.closest('a, button, input, textarea, select, summary, video, audio, [role="button"], [role="link"], [contenteditable="true"]')) return;
    const text = element !== this.viewport && !element.matches('.reflo-context-page, .reflo-context-target, .reflo-preview-body, img')
      && !element.closest('mjx-container');
    const selection = this.viewport.ownerDocument.getSelection();
    this.suppressClickUntil = 0;
    this.grab = { id: event.pointerId, x: event.clientX, y: event.clientY, scroll: this.viewport.scrollTop, mode: 'pending', text,
      selection: selection ? { anchor: selection.anchorNode, anchorOffset: selection.anchorOffset, focus: selection.focusNode, focusOffset: selection.focusOffset } : undefined };
  }
  private moveGrab(event: PointerEvent): void {
    const grab = this.grab;
    if (!grab || grab.id !== event.pointerId || !(event.buttons & 1)) return;
    const dx = event.clientX - grab.x, dy = event.clientY - grab.y;
    if (grab.mode === 'pending' && Math.hypot(dx, dy) > 5) {
      // Decide once: vertical reading gestures grab, horizontal text gestures
      // retain the browser's selection behavior. Shift-drag never enters here.
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || (grab.text && Math.abs(dy) <= Math.abs(dx))) {
        grab.mode = 'select'; return;
      }
      grab.mode = 'grab'; this.viewport.classList.add('is-grabbing');
      if (dy) this.intent(dy > 0 ? 'before' : 'after');
      this.clearGestureSelection(grab);
      try { this.viewport.setPointerCapture(event.pointerId); } catch { /* A completed contact needs no capture. */ }
    }
    if (grab.mode !== 'grab') return;
    event.preventDefault(); this.viewport.scrollTop = grab.scroll - dy;
  }
  private clearGestureSelection(grab: Grab): void {
    const selection = this.viewport.ownerDocument.getSelection(), previous = grab.selection;
    if (!selection || !selection.anchorNode || !selection.focusNode
      || !this.viewport.contains(selection.anchorNode) || !this.viewport.contains(selection.focusNode)) return;
    if (previous && previous.anchor === selection.anchorNode && previous.anchorOffset === selection.anchorOffset
      && previous.focus === selection.focusNode && previous.focusOffset === selection.focusOffset) return;
    selection.removeAllRanges();
  }
  private endGrab(): void {
    const grab = this.grab; this.grab = undefined;
    this.viewport.classList.remove('is-grabbing');
    if (!grab) return;
    if (grab.mode === 'grab') { this.clearGestureSelection(grab); this.suppressClickUntil = performance.now() + 700; }
    if (this.viewport.hasPointerCapture(grab.id)) this.viewport.releasePointerCapture(grab.id);
  }

  destroy(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.abort.abort(); this.observer?.disconnect(); this.endGrab();
    if (this.frame !== undefined) this.win.cancelAnimationFrame(this.frame);
    this.frame = undefined;
    // Restore the shared target before clearing any context nodes, synchronously.
    const ownsViewport = owners.get(this.viewport) === this;
    if (ownsViewport) {
      const parent = this.viewport.parentElement ?? this.parent;
      if (parent) parent.insertBefore(this.targetEl, this.viewport.parentElement === parent ? this.viewport : null);
      else this.targetEl.remove();
    }
    for (const page of this.pages) if (!page.target) this.release(page);
    for (const page of this.pending) this.release(page);
    this.pending.clear(); this.pages = []; this.anchor = undefined;
    this.touchIntent = undefined; this.edgeIntent = undefined;
    if (ownsViewport) {
      this.viewport.replaceChildren(); this.viewport.hidden = true;
      this.viewport.classList.remove('is-reader', 'is-grabbing');
      delete this.viewport.dataset.contextFrom; delete this.viewport.dataset.contextTo;
      if (this.originalTabIndex === null) this.viewport.removeAttribute('tabindex');
      else this.viewport.setAttribute('tabindex', this.originalTabIndex);
      this.busy(); owners.delete(this.viewport);
    }
  }
}
