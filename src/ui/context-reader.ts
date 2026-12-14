import { Component, type App } from 'obsidian';
import { ChangeSet, type ChangeDesc } from '@codemirror/state';
import { contextPage } from '../core/context';
import { contiguousEdit } from '../core/anchors';
import { renderPreviewMarkdown } from './preview-source';
import type { DocumentIndex, Span } from '../core/model';
import { createDetachedEl, isDOMElement } from './document-dom';
import { t } from '../i18n';
import { passageAt, type Passage } from './reading-position';

type Direction = 'before' | 'after';
interface Page { span: Span; el: HTMLElement; component?: Component; target: boolean; source?: string }
interface Anchor { el: HTMLElement; top: number; scroll: number; page: Page; trail: number[]; text: string | null }
/** A resumable page and block position, with no live renderer, DOM or document attached. */
export interface ReaderPosition { targetTop?: number; span?: Span; top: number; left: number; trail: number[] }
interface SelectionSnapshot { anchor: Node | null; anchorOffset: number; focus: Node | null; focusOffset: number }
function snapshotSelection(selection: Selection | null): SelectionSnapshot | undefined {
  if (selection) return { anchor: selection.anchorNode, anchorOffset: selection.anchorOffset,
    focus: selection.focusNode, focusOffset: selection.focusOffset };
}
function sameSelection(snapshot: SelectionSnapshot | undefined, selection: Selection | null): boolean {
  return snapshot?.anchor === selection?.anchorNode && snapshot?.anchorOffset === selection?.anchorOffset
    && snapshot?.focus === selection?.focusNode && snapshot?.focusOffset === selection?.focusOffset;
}
interface Grab {
  id: number; x: number; y: number; scroll: number;
  active: boolean; selection?: SelectionSnapshot;
}
/** Only page margins and rendered graphics use the primary button for panning. */
export function isPanSurface(element: Element): boolean {
  return element.matches('.reflo-preview-context, .reflo-context-page, .reflo-context-target, .reflo-preview-body, img')
    || Boolean(element.closest('mjx-container') && !element.closest('.reflo-copy-math'));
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
  private readonly win: NonNullable<Document['defaultView']>;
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
  private parked = false;
  private interacted = false;
  private preference: Direction = 'after';
  private previousScroll = 0;
  private initialTargetTop?: number;
  private suppressClickUntil = 0;
  private deferred?: { key: string; scroll: number; width: number; height: number };
  private edgeIntent?: Direction;
  private touchIntent?: { id: number; x: number; y: number; used: boolean };
  private selectionGesture = false;
  private selectionRevision = 0;
  private selectionOwned = false;
  private contentVersion = 0;
  private pendingChanges?: ChangeDesc;
  private expectedSource?: string;
  private awaitingIndex = false;
  private patching = false;
  private dirty = new Set<Page>();

  constructor(private app: App, private viewport: HTMLElement, private targetEl: HTMLElement,
    private index: DocumentIndex, target: Span, private path: string, private headingLinks = true) {
    this.win = viewport.ownerDocument.defaultView!;
    this.parent = viewport.parentElement;
    this.originalTabIndex = viewport.getAttribute('tabindex');
    const el = createDetachedEl(viewport.ownerDocument, 'div');
    el.className = 'reflo-context-target';
    this.targetPage = { el, target: true, span: { from: target.from, to: target.to } };
    this.describe(this.targetPage);
  }

  /** Stop geometry work before a finished page leaves the document. In-flight
   * pages use the ordinary bookmark path instead of measuring detached nodes. */
  park(): boolean {
    if (this.disposed || this.loading || this.patching || this.awaitingIndex || this.dirty.size ||
      this.selectionGesture || this.pages.length > 8 || this.grab || !this.started) return false;
    this.parked = true;
    this.observer?.disconnect();
    if (this.frame !== undefined) this.win.cancelAnimationFrame(this.frame);
    this.frame = undefined;
    this.edgeIntent = undefined;
    this.busy();
    return true;
  }

  resume(top: number, left: number): void {
    if (this.disposed || !this.parked) return;
    this.parked = false;
    this.viewport.scrollTop = top;
    this.viewport.scrollLeft = left;
    if (this.viewport.clientHeight) {
      // A resize or font load during the visit may have shifted the saved line.
      this.restoreAnchor(this.anchor);
      this.rememberAnchor();
    }
    this.observer?.observe(this.viewport);
    for (const page of this.pages) this.observer?.observe(page.el);
    this.schedule();
  }

  bookmark(): ReaderPosition | undefined {
    const anchor = this.captureAnchor();
    if (!anchor) return;
    if (this.viewport.clientHeight) this.anchor = anchor;
    return { targetTop: this.initialTargetTop, span: anchor.page.target ? undefined : { ...anchor.page.span }, top: anchor.top,
      left: this.viewport.scrollLeft, trail: anchor.trail };
  }

  /** The window slides in both directions. Its numeric scrollTop changes
   * even when the reader stays still, so compare the rendered target instead. */
  passage(): Passage | undefined {
    if (this.disposed || this.parked || !this.viewport.clientHeight || this.awaitingIndex) return;
    const box = this.viewport.getBoundingClientRect();
    if (this.viewport.contains(this.targetPage.el) && (this.initialTargetTop === undefined ||
        Math.abs(this.targetPage.el.getBoundingClientRect().top - box.top - this.initialTargetTop) < 12)) return;
    const y = box.top + box.height / 2;
    let closest: Page | undefined, distance = Infinity;
    for (const page of this.pages) {
      const rect = page.el.getBoundingClientRect();
      if (!rect.height || rect.top >= box.bottom || rect.bottom <= box.top) continue;
      const gap = Math.max(0, rect.top - y, y - rect.bottom);
      if (gap < distance) { distance = gap; closest = page; }
    }
    if (!closest || this.dirty.has(closest)) return;
    const { from, to } = closest.span;
    const markdown = this.index.source.slice(from, to);
    if (closest.target) {
      // Keep the original formula's precise tag, including on multi-tag rows.
      if (this.targetEl.querySelector('.reflo-math-focus') || markdown.startsWith('$')) return;
      return passageAt(this.targetEl, markdown, from, y);
    }
    return passageAt(closest.el, markdown, from, y);
  }

  async open(position?: ReaderPosition): Promise<void> {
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
      let restored = this.targetPage;
      const span = position?.span;
      // Jump straight to a saved page even if the reader travelled hundreds of
      // pages away. next() reattaches the original target when needed.
      if (span && span.from >= 0 && span.to <= this.index.source.length && span.from < span.to
        && (span.from >= this.targetPage.span.to || span.to <= this.targetPage.span.from)
        && await this.extend('after', false, false, span)) {
        if (this.disposed) return;
        this.observer?.unobserve(this.targetPage.el);
        this.targetPage.el.remove();
        this.pages.shift();
        restored = this.pages[0];
        this.describeRange();
      }
      await this.extend('before');
      if (this.disposed) return;
      await this.extend('after');
      if (this.disposed) return;
      if (position && (!span || restored !== this.targetPage) && !this.interacted) {
        let block = restored.el;
        for (const childIndex of position.trail) {
          const child = block.children[childIndex];
          if (!child?.instanceOf(HTMLElement)) break;
          block = child;
        }
        const delta = () => block.getBoundingClientRect().top - this.viewport.getBoundingClientRect().top - position.top;
        // Preload enough following material for scrollTop not to clamp early.
        while (!this.disposed && !this.interacted && this.pages.length < 7
          && this.viewport.scrollHeight - this.viewport.scrollTop - this.viewport.clientHeight < delta()) {
          if (!await this.extend('after')) break;
        }
        if (this.disposed) return;
        if (!this.interacted) { this.scrollBy(delta()); this.viewport.scrollLeft = position.left; }
      } else if (!this.interacted && this.viewport.clientHeight) {
        const focus = this.targetEl.querySelector<HTMLElement>('.reflo-math-focus') ?? this.targetPage.el;
        const distance = focus.getBoundingClientRect().top - this.viewport.getBoundingClientRect().top;
        this.scrollBy(distance - Math.min(80, this.viewport.clientHeight / 4));
      }
      this.initialTargetTop = position?.targetTop ??
        (this.targetPage.el.getBoundingClientRect().top - this.viewport.getBoundingClientRect().top);
      this.rememberAnchor();
    } catch (error) {
      this.destroy();
      throw error;
    } finally {
      this.loading = false; this.busy();
    }
    this.schedule();
  }

  /** Preview-level pointer tracking also receives releases outside this viewport. */
  setSelectionGesture(active: boolean): void {
    if (this.disposed || this.selectionGesture === active) return;
    this.selectionGesture = active;
    this.selectionRevision++;
    this.deferred = undefined;
    // A drag's pending edge intent must not retire its finished selection.
    if (!active) this.edgeIntent = undefined;
    this.schedule();
  }

  /** Queue exact editor changes; keep the displayed DOM until its new index is ready. */
  mapPositions(changes: ChangeDesc, source?: string): void {
    if (this.disposed || changes.empty) return;
    this.pendingChanges = this.pendingChanges && this.pendingChanges.newLength === changes.length
      ? this.pendingChanges.composeDesc(changes) : changes;
    this.expectedSource = source;
    this.awaitingIndex = true;
    this.contentVersion++;
  }

  /** Rebase cached page bounds and replace only pages whose original text changed. */
  async update(index: DocumentIndex, target: Span): Promise<void> {
    if (this.disposed || (this.expectedSource !== undefined && index.source !== this.expectedSource)) return;
    const oldTarget = this.targetPage.span;
    const sameSource = this.index.source === index.source;
    const queued = this.pendingChanges;
    const edit = !sameSource ? contiguousEdit(this.index.source, index.source) : undefined;
    const changes = !sameSource && queued?.length === this.index.source.length && queued.newLength === index.source.length
      ? queued : ChangeSet.of(edit ? [edit] : [], this.index.source.length);
    this.pendingChanges = undefined; this.expectedSource = undefined; this.awaitingIndex = false;
    if (sameSource && target.from === oldTarget.from && target.to === oldTarget.to) {
      this.index = index; this.schedule(); return;
    }
    if (!sameSource) this.contentVersion++;
    for (const page of this.pages) if (!page.target) {
      const old = page.span;
      const mapped = sameSource ? { ...old } : { from: changes.mapPos(old.from, -1), to: changes.mapPos(old.to, -1) };
      if (old.to === oldTarget.from) mapped.to = target.from;
      if (old.from === oldTarget.to) mapped.from = target.to;
      const from = Math.max(0, Math.min(mapped.from, index.source.length));
      page.span = { from, to: Math.max(from, Math.min(mapped.to, index.source.length)) };
      this.describe(page);
      if (page.source !== index.source.slice(page.span.from, page.span.to)) this.dirty.add(page);
    }
    this.index = index;
    this.targetPage.span = { ...target }; this.describe(this.targetPage);
    this.failed.clear(); this.deferred = undefined; this.edgeIntent = undefined;
    this.describeRange();
    await this.refreshPages();
    this.schedule();
  }

  /** Commit a newly rendered target without collapsing or reopening the reader. */
  replaceTarget(element: HTMLElement): void {
    if (this.disposed || element === this.targetEl) return;
    const anchor = this.captureAnchor();
    this.targetEl.replaceWith(element); this.targetEl = element;
    if (!this.targetPage.el.contains(element)) this.targetPage.el.appendChild(element);
    this.restoreAnchor(anchor); this.rememberAnchor();
  }

  private async refreshPages(): Promise<void> {
    if (this.disposed || this.patching || this.awaitingIndex || !this.dirty.size) return;
    const selected = this.selectedPages();
    const pages = [...this.dirty].filter(page => this.pages.includes(page) && !selected.has(page));
    if (this.selectionGesture || !pages.length) return;
    const version = this.contentVersion, index = this.index;
    this.patching = true; this.busy();
    const replacements: Array<{ page: Page; next: Page }> = [];
    try {
      for (const page of pages) {
        const el = createDetachedEl(this.viewport.ownerDocument, 'div', { cls: page.el.className });
        const component = new PageComponent(); component.load();
        const next: Page = { el, component, target: false, span: { ...page.span },
          source: index.source.slice(page.span.from, page.span.to) };
        this.pending.add(next); this.describe(next);
        try {
          await renderPreviewMarkdown(this.app, next.source!, el, this.path, component,
            { references: 'labels', headingLinks: this.headingLinks, index, span: next.span });
        } catch (error) {
          this.pending.delete(next); this.release(next);
          // Keep the last readable page; another source edit can retry it.
          if (version === this.contentVersion) this.dirty.delete(page);
          if (!this.disposed) console.error('Reference Buoys: context page refresh failed', error);
          continue;
        }
        if (this.disposed || version !== this.contentVersion) {
          this.pending.delete(next); this.release(next); break;
        }
        replacements.push({ page, next });
      }
      const anchor = this.captureAnchor(), protectedPages = this.selectedPages();
      for (const { page, next } of replacements) {
        this.pending.delete(next);
        if (this.disposed || version !== this.contentVersion || this.selectionGesture
          || protectedPages.has(page) || !this.pages.includes(page)) { this.release(next); continue; }
        const old = { ...page };
        this.observer?.unobserve(old.el);
        old.el.replaceWith(next.el);
        page.el = next.el; page.component = next.component; page.source = next.source;
        this.dirty.delete(page); this.release(old);
        this.observer?.observe(page.el);
      }
      this.restoreAnchor(anchor); this.rememberAnchor();
    } finally {
      for (const { next } of replacements) if (this.pending.delete(next)) this.release(next);
      this.patching = false; this.busy();
      // A newer index may have arrived during a slow embed render. Its update
      // could not schedule while patching; resume it after dropping stale DOM.
      if (!this.disposed && version !== this.contentVersion) this.schedule();
    }
  }

  private listen(): void {
    const signal = this.abort.signal;
    this.viewport.ownerDocument.addEventListener('selectionchange', () => {
      if (this.parked) return;
      const selection = this.viewport.ownerDocument.getSelection();
      const owned = !!selection?.anchorNode && this.viewport.contains(selection.anchorNode);
      const retained = this.pages.filter(page => !page.target).length > 7;
      if (!owned && !this.selectionOwned && !retained) return;
      this.selectionOwned = owned;
      this.selectionRevision++;
      this.deferred = undefined;
      this.schedule();
    }, { signal });
    this.viewport.addEventListener('scroll', () => {
      if (this.parked) return;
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
      if (event.altKey || event.ctrlKey || event.metaKey || (isDOMElement(event.target)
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
      if (this.grab) event.preventDefault();
    }, { signal });
    this.viewport.addEventListener('selectstart', event => {
      if (this.grab?.active) event.preventDefault();
    }, { signal });
    if (this.win.ResizeObserver) {
      this.observer = new this.win.ResizeObserver(() => {
        if (this.disposed || this.parked || !this.viewport.clientHeight) return;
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

  private async extend(direction: Direction, advanceWindow = false, releaseSelection = false, resume?: Span): Promise<boolean> {
    const span = resume ?? this.next(direction);
    if (!span || this.disposed || this.awaitingIndex || this.patching) return false;
    const version = this.contentVersion;
    const selectionRevision = this.selectionRevision;
    const selectionState = releaseSelection ? snapshotSelection(this.viewport.ownerDocument.getSelection()) : undefined;
    const boundary = direction === 'before' ? this.pages[0].span.from : this.pages.at(-1)!.span.to;
    const key = `${direction}:${boundary}`;
    if (this.failed.has(key)) return false;
    let page: Page;
    if (span === 'target') page = this.targetPage;
    else {
      if (span.to <= span.from) return false;
      const el = createDetachedEl(this.viewport.ownerDocument, 'div');
      el.className = 'reflo-context-page';
      const component = new PageComponent(); component.load();
      page = { el, component, span, target: false, source: this.index.source.slice(span.from, span.to) };
      this.describe(page); this.pending.add(page);
      try {
        await renderPreviewMarkdown(this.app, page.source!, el, this.path, component,
          { references: 'labels', headingLinks: this.headingLinks, index: this.index, span });
      } catch (error) {
        this.pending.delete(page); this.release(page);
        this.failed.add(key);
        throw error;
      }
      this.pending.delete(page);
      if (this.disposed || version !== this.contentVersion) { this.release(page); return false; }
    }
    // Rendering may have yielded while the reader scrolled away or reversed.
    const slide = advanceWindow && this.preference === direction && this.atEdge(direction);
    const anchor = this.captureAnchor();
    if (direction === 'before') { this.pages.unshift(page); this.viewport.prepend(page.el); }
    else { this.pages.push(page); this.viewport.appendChild(page.el); }
    this.observer?.observe(page.el);
    this.restoreAnchor(anchor);
    const canRelease = releaseSelection && selectionRevision === this.selectionRevision
      && sameSelection(selectionState, this.viewport.ownerDocument.getSelection());
    this.trim(direction, slide, canRelease);
    this.describeRange();
    this.rememberAnchor();
    const retained = this.pages.includes(page);
    if (!retained) this.deferred = { key, scroll: this.viewport.scrollTop, width: this.viewport.clientWidth, height: this.viewport.clientHeight };
    return retained;
  }

  private trim(direction: Direction, advanceWindow: boolean, releaseSelection = false): void {
    let selected = this.selectedPages();
    if (selected.size && !this.selectionGesture && releaseSelection) {
      const opposite = direction === 'after' ? this.pages[0] : this.pages.at(-1)!;
      // Keeping a finished selection is useful until the reader deliberately
      // leaves it behind. It must not hold the rest of the note in the DOM.
      if (!this.selectionVisible() || (advanceWindow && selected.has(opposite))) {
        this.viewport.ownerDocument.getSelection()?.removeAllRanges();
        selected = new Set();
      }
    }
    while (this.pages.filter(page => !page.target && !selected.has(page)).length > 7) {
      const box = this.viewport.getBoundingClientRect();
      const first = this.pages[0], last = this.pages.at(-1)!;
      const firstOffscreen = first.el.getBoundingClientRect().bottom <= box.top + 1;
      const lastOffscreen = last.el.getBoundingClientRect().top >= box.bottom - 1;
      // Usually trim opposite the reading direction. If the reader reversed
      // while rendering, discard the other offscreen edge instead.
      let removeFirst = advanceWindow ? direction === 'after' : firstOffscreen && (!lastOffscreen || direction === 'after');
      // Preserve every selected node, including across more than seven pages.
      // Only the surrounding unselected buffer is capped. If its other edge
      // is also selected, the remaining pages necessarily belong to the range.
      if (selected.has(removeFirst ? first : last)) {
        if (selected.has(removeFirst ? last : first)) break;
        removeFirst = !removeFirst;
      }
      const removed = removeFirst ? this.pages.shift()! : this.pages.pop()!;
      const anchor = this.captureAnchor();
      this.observer?.unobserve(removed.el);
      if (removed.target) removed.el.remove();
      else this.release(removed);
      this.restoreAnchor(anchor);
    }
  }

  private selectedPages(): Set<Page> {
    const selection = this.viewport.ownerDocument.getSelection();
    const result = new Set<Page>();
    if (!selection?.anchorNode || !this.viewport.contains(selection.anchorNode)
      || (!this.selectionGesture && selection.isCollapsed)) return result;
    for (let at = 0; at < selection.rangeCount; at++) {
      const range = selection.getRangeAt(at);
      for (const page of this.pages) if (range.intersectsNode(page.el)) result.add(page);
    }
    return result;
  }

  private selectionVisible(): boolean {
    const selection = this.viewport.ownerDocument.getSelection();
    const box = this.viewport.getBoundingClientRect();
    if (!selection?.anchorNode || !this.viewport.contains(selection.anchorNode)) return false;
    for (let at = 0; at < selection.rangeCount; at++) {
      const range = selection.getRangeAt(at);
      if (!range.intersectsNode(this.viewport)) continue;
      const bounds = range.getBoundingClientRect();
      if (bounds.bottom > box.top && bounds.top < box.bottom) return true;
    }
    return false;
  }

  private schedule(): void {
    if (this.disposed || this.parked || owners.get(this.viewport) !== this || this.loading || this.patching || this.awaitingIndex || this.frame !== undefined) return;
    this.frame = this.win.requestAnimationFrame(() => {
      this.frame = undefined;
      void this.fill();
    });
    this.busy();
  }
  private async fill(): Promise<void> {
    if (this.disposed || this.loading || this.patching || this.awaitingIndex || !this.viewport.isConnected || !this.viewport.clientHeight) { this.busy(); return; }
    const version = this.contentVersion;
    if (this.dirty.size) await this.refreshPages();
    if (this.disposed || this.awaitingIndex) { this.busy(); return; }
    const requested = this.edgeIntent;
    this.edgeIntent = undefined;
    const releaseSelection = requested !== undefined && !this.selectionGesture;
    this.trim(this.preference, false, releaseSelection);
    this.describeRange(); this.rememberAnchor();
    const threshold = Math.min(240, this.viewport.clientHeight / 2);
    const near = (direction: Direction) => direction === 'before' ? this.viewport.scrollTop < threshold
      : this.viewport.scrollHeight - this.viewport.clientHeight - this.viewport.scrollTop < threshold;
    const selected = this.selectedPages();
    const atCap = this.pages.filter(page => !page.target && !selected.has(page)).length >= 7;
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
    try { changed = await this.extend(direction, advanceWindow, releaseSelection); }
    catch (error) {
      if (!this.disposed) {
        console.error('Reference Buoys: context page rendering failed', error);
        if (!this.viewport.querySelector('.reflo-context-error')) {
          const notice = createDetachedEl(this.viewport.ownerDocument, 'p');
          notice.className = 'reflo-context-error'; notice.setAttribute('role', 'status');
          notice.textContent = t('上下文加载失败，请收起后重新展开。', 'Failed to load context. Collapse it and try again.'); this.viewport.appendChild(notice);
        }
      }
    } finally { this.loading = false; this.busy(); }
    if (changed || this.edgeIntent || version !== this.contentVersion) this.schedule();
  }

  private captureAnchor(): Anchor | undefined {
    const top = this.viewport.getBoundingClientRect().top;
    const page = this.pages.find(page => page.el.getBoundingClientRect().bottom > top + 1) ?? this.pages.at(-1);
    if (!page) return;
    let el = page.el;
    // Anchor a visible block inside the page, so an image in an earlier block
    // of that same page can grow without pushing the reader's line away.
    for (let depth = 0; depth < 4 && !el.matches('p, h1, h2, h3, h4, h5, h6, pre, table, ul, ol, blockquote, img, mjx-container'); depth++) {
      const child = [...el.children].find(child => child.instanceOf(HTMLElement)
        && child.getBoundingClientRect().height > 0 && child.getBoundingClientRect().bottom > top + 1);
      if (!child?.instanceOf(HTMLElement)) break;
      el = child;
    }
    const trail: number[] = [];
    for (let child = el; child !== page.el && child.parentElement; child = child.parentElement) {
      trail.unshift([...child.parentElement.children].indexOf(child));
    }
    return { el, top: el.getBoundingClientRect().top - top, scroll: this.viewport.scrollTop, page, trail, text: el.textContent };
  }
  private restoreAnchor(anchor?: Anchor): void {
    if (!anchor) return;
    let element = anchor.el;
    if (!this.viewport.contains(element) && this.pages.includes(anchor.page)) {
      const matches = [...anchor.page.el.querySelectorAll<HTMLElement>(anchor.el.tagName.toLowerCase())]
        .filter(candidate => candidate.textContent === anchor.text);
      if (matches.length === 1) element = matches[0];
      else {
        element = anchor.page.el;
        for (const at of anchor.trail) {
          const child = element.children[at];
          if (!child?.instanceOf(HTMLElement)) break;
          element = child;
        }
      }
    }
    if (this.viewport.contains(element)) this.scrollBy(element.getBoundingClientRect().top - this.viewport.getBoundingClientRect().top - anchor.top);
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
    const value = !this.disposed && (this.loading || this.patching || this.frame !== undefined) ? 'true' : 'false';
    this.viewport.setAttribute('aria-busy', value); this.viewport.dataset.contextLoading = value;
  }
  private release(page: Page): void {
    this.dirty.delete(page);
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
    const element = isDOMElement(event.target) ? event.target : undefined;
    if (!element || !isPanSurface(element) || element.closest('a, button, input, textarea, select, summary, video, audio, [role="button"], [role="link"], [contenteditable="true"]')) return;
    this.suppressClickUntil = 0;
    this.grab = { id: event.pointerId, x: event.clientX, y: event.clientY, scroll: this.viewport.scrollTop, active: false,
      selection: snapshotSelection(this.viewport.ownerDocument.getSelection()) };
  }
  private moveGrab(event: PointerEvent): void {
    const grab = this.grab;
    if (!grab || grab.id !== event.pointerId || !(event.buttons & 1)) return;
    const dx = event.clientX - grab.x, dy = event.clientY - grab.y;
    if (!grab.active && Math.hypot(dx, dy) > 5) {
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) { this.endGrab(); return; }
      grab.active = true; this.viewport.classList.add('is-grabbing');
      if (dy) this.intent(dy > 0 ? 'before' : 'after');
      this.clearGestureSelection(grab);
      try { this.viewport.setPointerCapture(event.pointerId); } catch { /* A completed contact needs no capture. */ }
    }
    if (!grab.active) return;
    event.preventDefault(); this.viewport.scrollTop = grab.scroll - dy;
  }
  private clearGestureSelection(grab: Grab): void {
    const selection = this.viewport.ownerDocument.getSelection(), previous = grab.selection;
    if (!selection || !selection.anchorNode || !selection.focusNode
      || !this.viewport.contains(selection.anchorNode) || !this.viewport.contains(selection.focusNode)) return;
    if (sameSelection(previous, selection)) return;
    selection.removeAllRanges();
  }
  private endGrab(): void {
    const grab = this.grab; this.grab = undefined;
    this.viewport.classList.remove('is-grabbing');
    if (!grab) return;
    if (grab.active) { this.clearGestureSelection(grab); this.suppressClickUntil = performance.now() + 700; }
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
