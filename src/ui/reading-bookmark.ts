import type { MarkdownView } from 'obsidian';
import type { EditorView } from '@codemirror/view';
import type ReferenceBuoysPlugin from '../main';
import type { ReadingMark } from '../reading-bookmarks';
import { t } from '../i18n';
import { clamp } from './dom';
import { createDetachedEl } from './document-dom';

const palette = ['#337f70', '#cb7043', '#577bc6', '#a365a7', '#b99830', '#c75271', '#428ca9', '#7c9442'];
const color = (id: number) => palette[id] ?? 'hsl(' + (id * 137.508 % 360) + ' 52% 48%)';

type Press = {
  button: HTMLButtonElement; pointer: number; x: number; y: number; timer?: number;
  selected: boolean; moved: boolean; rect: DOMRect; start: DOMRect;
};

// Only CodeMirror views with active bookmarks need geometry notifications.
const tabs = new WeakMap<EditorView, ReadingBookmarkTab>();
export function bookmarkLayoutChanged(cm: EditorView): void {
  tabs.get(cm)?.schedule();
}

// Use CodeMirror's height map while a line is virtualized. Once mounted,
// measure the saved character to distinguish visual rows within a paragraph.
function editorRows(cm: EditorView, marks: ReadingMark[]): number[] {
  const doc = cm.state.doc;
  let top: number | undefined;
  return marks.map(mark => {
    const row = doc.line(Math.min(doc.lines, mark.line + 1));
    const offset = row.from + Math.min(mark.ch, row.length);
    const coords = offset >= cm.viewport.from && offset <= cm.viewport.to
      ? cm.coordsAtPos(offset, offset === row.to ? -1 : 1) : null;
    if (coords) return (coords.top + coords.bottom) / 2;
    const block = cm.lineBlockAt(offset);
    return (top ??= cm.documentTop) + (block.top + block.bottom) / 2;
  });
}

// Sort by source order, then distribute only colliding marks. A backward
// pass fits a stack to the bottom just as the forward pass fits the top.
function arrange(rows: number[], top: number, bottom: number, spacing: number): number[] {
  const y: number[] = [];
  for (const row of rows) y.push(Math.max(row, y.length ? y[y.length - 1] + spacing : top));
  for (let i = y.length - 1; i >= 0; i--) y[i] = Math.min(y[i], bottom - (y.length - 1 - i) * spacing);
  return y;
}

// CodeMirror can recycle its visible lines without moving any bookmark.
function setDimensions(el: HTMLElement, values: Record<string, string>): void {
  if (Object.keys(values).some(key => el.style.getPropertyValue(key) !== values[key])) el.setCssProps(values);
}

export class ReadingBookmarkTab {
  private readonly win: Window;
  private readonly abort = new AbortController();
  private readonly buttons = new Map<number, HTMLButtonElement>();
  private readonly observer: ResizeObserver;
  private frame?: number;
  private path?: string;
  private marks: ReadingMark[] = [];
  private selected?: HTMLButtonElement;
  private press?: Press;
  private readonly rail: HTMLElement;
  private readonly sections: MutationObserver;
  private editor?: EditorView;
  private viewport?: HTMLElement;
  private observed?: HTMLElement;
  private anchors: number[] = [];

  constructor(private host: ReferenceBuoysPlugin, private view: MarkdownView) {
    const root = view.contentEl, doc = root.ownerDocument, signal = this.abort.signal;
    this.win = doc.defaultView!;
    this.observer = new ResizeObserver(() => this.schedule());
    this.sections = new MutationObserver(() => this.schedule());
    this.rail = createDetachedEl(doc, 'div', { cls: 'reflo-bookmark-rail' });
    // Only the descriptive state changes at rest. No scroll handler positions the flags.
    root.addEventListener('scrollend', e => {
      if (e.target === this.viewport) this.edges();
    }, { signal, passive: true, capture: true });
    doc.addEventListener('pointerdown', e => {
      const active = this.press?.button ?? this.selected;
      if (active && (!e.isPrimary || !e.composedPath().includes(active))) this.dismiss();
    }, { signal, capture: true });
    doc.addEventListener('keydown', e => { if (e.key === 'Escape') this.dismiss(); }, { signal });
    this.win.addEventListener('blur', () => this.dismiss(), { signal });
  }

  schedule(): void {
    if (!this.buttons.size || this.frame !== undefined) return;
    this.frame = this.win.requestAnimationFrame(() => {
      this.frame = undefined;
      this.layout();
    });
  }

  render(): void {
    const path = this.view.file?.path;
    if (this.path !== path) {
      this.dismiss();
      this.path = path;
    }
    this.marks = path && this.host.settings.showReadingBookmark ? this.host.bookmarks.list(this.view) : [];
    const live = new Set(this.marks.map(m => m.id));
    for (const [id, button] of this.buttons) {
      if (live.has(id)) continue;
      if (this.press?.button === button || this.selected === button) this.dismiss();
      button.parentElement?.remove();
      this.buttons.delete(id);
    }
    if (!this.marks.length) {
      this.unmount();
      return;
    }
    this.marks.sort((a, b) => a.line - b.line || a.ch - b.ch || a.id - b.id);
    for (const mark of this.marks) {
      const button = this.buttons.get(mark.id) ?? this.create(mark.id);
      const label = (mark.approximate ? '≈' : '') + (mark.line + 1);
      const name = t('书签 ' + (mark.id + 1) + ' · 第 ' + label + ' 行', 'Bookmark ' + (mark.id + 1) + ' · Line ' + label);
      if (button.getAttribute('aria-label') !== name) {
        button.setAttribute('aria-label', name);
        button.dataset.line = String(mark.line);
        button.setAttribute('aria-description', t('点一下放大，再点跳转，拖动移位，长按删除。',
          'Tap to enlarge, then tap to jump, drag to move, or hold to delete.'));
      }
    }
    this.schedule();
  }

  private unmount(): void {
    this.observer.disconnect();
    this.sections.disconnect();
    if (this.editor) tabs.delete(this.editor);
    this.viewport?.removeClass('reflo-bookmark-relative');
    this.rail.remove();
    this.viewport = this.observed = this.editor = undefined;
    this.anchors = [];
  }

  private mount(viewport: HTMLElement, content: HTMLElement, cm?: EditorView): void {
    if (this.viewport === viewport && this.observed === content && this.rail.parentElement === viewport) return;
    this.dismiss();
    this.unmount();
    this.viewport = viewport;
    this.observed = content;
    this.editor = cm;
    if (this.win.getComputedStyle(viewport).position === 'static') viewport.addClass('reflo-bookmark-relative');
    viewport.appendChild(this.rail);
    // Reattach if the host swaps the editor and reading view during a mode switch.
    this.sections.observe(this.view.contentEl, { childList: true });
    this.observer.observe(viewport);
    if (content !== viewport) this.observer.observe(content);
    if (cm) tabs.set(cm, this);
    else {
      // Reading mode recycles rendered sections, sometimes without changing the total height.
      this.sections.observe(viewport, { childList: true });
      if (content !== viewport) this.sections.observe(content, { childList: true, attributeFilter: ['style'] });
    }
  }

  private edges(): void {
    if (!this.viewport) return;
    const top = this.viewport.scrollTop, bottom = top + this.viewport.clientHeight;
    this.marks.forEach((mark, index) => {
      const anchor = this.anchors[index];
      if (anchor === undefined) return;
      const edge = anchor < top ? 'top' : anchor > bottom ? 'bottom' : 'inline';
      const button = this.buttons.get(mark.id)!;
      if (button.dataset.edge !== edge) button.dataset.edge = edge;
    });
  }

  private layout(): void {
    if (!this.marks.length || this.path !== this.view.file?.path) return;
    const root = this.view.contentEl;
    const source = this.view.getMode() === 'source';
    const cm = source ? this.host.cmForView(this.view) : undefined;
    const viewport = source ? cm?.scrollDOM : root.querySelector<HTMLElement>('.markdown-preview-view');
    if (!viewport) {
      this.unmount();
      // A restored pane may not have an editor yet. Watch only until it mounts.
      this.sections.observe(root, { childList: true, subtree: true });
      return;
    }
    const content = cm?.contentDOM ?? viewport.querySelector<HTMLElement>('.markdown-preview-sizer') ?? viewport;
    this.mount(viewport, content, cm);
    const height = viewport.clientHeight;
    if (!height || !viewport.clientWidth) return;
    // Reading coordinates can flush CodeMirror's pending measurement and scroll correction.
    const rows = cm ? editorRows(cm, this.marks) : this.host.bookmarks.readingRows(this.view, viewport, this.marks);
    const box = viewport.getBoundingClientRect();
    // Document coordinates survive scrolling. Measure the text itself, not scrollHeight:
    // the previous rail must never keep a shorter edited document artificially tall.
    const offset = viewport.scrollTop - box.top - viewport.clientTop;
    const end = content === viewport
      ? Array.from(viewport.children).reduce((y, el) => el === this.rail ? y : Math.max(y, el.getBoundingClientRect().bottom + offset), 0)
      : content.getBoundingClientRect().bottom + offset;
    const span = Math.max(height, Math.floor(end));
    this.anchors = rows.map(row => row + offset);
    const spacing = Math.min(34, height / rows.length);
    const y = arrange(this.anchors, spacing / 2, span - spacing / 2, spacing);
    this.edges();
    setDimensions(this.rail, { '--reflo-span': span + 'px', '--reflo-hit': spacing + 'px' });
    for (const [index, mark] of this.marks.entries()) {
      const track = this.buttons.get(mark.id)!.parentElement!;
      // Each independent sticky button reserves one hit area for every earlier
      // and later bookmark. No collision pass is needed as an edge approaches.
      setDimensions(track, {
        '--reflo-start': (y[index] - spacing / 2) + 'px',
        '--reflo-above': index * spacing + 'px',
        '--reflo-below': (rows.length - index - 1) * spacing + 'px'
      });
    }
  }

  private create(id: number): HTMLButtonElement {
    const track = this.rail.createDiv({ cls: 'reflo-bookmark-track' });
    const button = track.createEl('button', {
      cls: 'reflo-bookmark', attr: { type: 'button', 'aria-pressed': 'false', 'data-id': String(id) }
    });
    button.setCssProps({ '--reflo-ink': color(id) });
    button.createSpan({ cls: 'reflo-bookmark-face', attr: { 'aria-hidden': 'true' } });
    this.buttons.set(id, button);
    button.addEventListener('contextmenu', e => { e.preventDefault(); e.stopPropagation(); });
    button.addEventListener('pointerdown', e => this.start(e, button, id));
    button.addEventListener('pointermove', e => this.move(e));
    button.addEventListener('pointerup', e => this.end(e, button, id));
    for (const event of ['pointercancel', 'lostpointercapture']) {
      button.addEventListener(event, () => { if (this.press?.button === button) this.dismiss(); });
    }
    // Touch and mouse activation have already been handled on pointerup.
    // Preserve keyboard and assistive-technology clicks without a pointer.
    button.addEventListener('click', e => {
      e.preventDefault(); e.stopPropagation();
      if (!e.detail && this.valid(button, id)) this.activate(button, id);
    });
    return button;
  }

  private valid(button: HTMLButtonElement, id: number): boolean {
    return this.path === this.view.file?.path && this.buttons.get(id) === button && button.isConnected;
  }

  private activate(button: HTMLButtonElement, id: number): void {
    const jump = this.selected === button;
    this.dismiss();
    if (jump) this.host.bookmarks.resume(this.view, id);
    else {
      this.selected = button;
      button.setAttribute('aria-pressed', 'true');
    }
  }

  private start(e: PointerEvent, button: HTMLButtonElement, id: number): void {
    if (!e.isPrimary || e.button !== 0 || this.press || !this.valid(button, id)) return;
    e.preventDefault();
    button.setPointerCapture(e.pointerId);
    const press: Press = this.press = { button, pointer: e.pointerId, x: e.clientX, y: e.clientY,
      selected: button === this.selected, moved: false, rect: (this.viewport ?? this.view.contentEl).getBoundingClientRect(),
      start: button.getBoundingClientRect() };
    if (press.selected) {
      button.classList.add('is-holding');
      press.timer = this.win.setTimeout(() => {
        if (this.press !== press || press.moved || !this.valid(button, id)) return;
        this.dismiss();
        this.host.bookmarks.clear(this.view, id);
      }, 700);
    }
  }

  private move(e: PointerEvent): void {
    const p = this.press;
    if (!p || p.pointer !== e.pointerId) return;
    if (!p.moved) {
      if (Math.hypot(e.clientX - p.x, e.clientY - p.y) < 7) return;
      p.moved = true;
      this.win.clearTimeout(p.timer);
      if (!p.selected) return;
      p.button.classList.remove('is-holding');
      p.button.classList.add('is-dragging');
    }
    if (!p.selected) return;
    const x = clamp(e.clientX - p.rect.left - 18, 0, p.rect.width - 40);
    const y = clamp(e.clientY - p.rect.top, 12, p.rect.height - 12);
    // Keep the button in its original track so touch pointer capture survives.
    p.button.setCssProps({ '--reflo-x': x + 'px', '--reflo-y': (y + p.rect.top - p.start.top - p.start.height / 2) + 'px' });
  }

  private end(e: PointerEvent, button: HTMLButtonElement, id: number): void {
    const p = this.press;
    if (!p || p.pointer !== e.pointerId) return;
    e.preventDefault();
    this.win.clearTimeout(p.timer);
    this.press = undefined;
    button.classList.remove('is-holding');
    if (!this.valid(button, id)) { this.dismiss(); return; }
    if (!p.moved) { this.activate(button, id); return; }
    if (!p.selected) return;
    const before = button.getBoundingClientRect();
    this.dismiss();
    button.classList.remove('is-dragging');
    button.setCssProps({ '--reflo-x': '0px', '--reflo-y': '0px' });
    if (e.clientY >= p.rect.top && e.clientY <= p.rect.bottom && e.clientX >= p.rect.left && e.clientX <= p.rect.right) {
      this.host.bookmarks.save(this.view, id, e.clientY);
    }
    this.layout();
    if (!this.win.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      const after = button.getBoundingClientRect();
      const x = before.left - after.left, y = before.top - after.top;
      button.animate([{ translate: x + 'px ' + y + 'px' }, { translate: '0px 0px' }],
        { duration: 285, easing: 'cubic-bezier(.18,.84,.28,1.06)' });
    }
  }

  private dismiss(): void {
    if (this.press) {
      const { timer, button, pointer } = this.press;
      this.press = undefined;
      this.win.clearTimeout(timer);
      if (button.hasPointerCapture(pointer)) button.releasePointerCapture(pointer);
      button.classList.remove('is-holding', 'is-dragging');
      button.setCssProps({ '--reflo-x': '0px', '--reflo-y': '0px' });
      this.schedule();
    }
    this.selected?.setAttribute('aria-pressed', 'false');
    this.selected = undefined;
  }

  destroy(): void {
    this.dismiss();
    this.abort.abort();
    this.unmount();
    if (this.frame !== undefined) this.win.cancelAnimationFrame(this.frame);
    for (const button of this.buttons.values()) button.remove();
    this.buttons.clear();
  }
}
