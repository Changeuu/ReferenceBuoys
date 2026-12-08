import { type MarkdownView, Component, finishRenderMath, loadMathJax, renderMath, setIcon } from 'obsidian';
import type { EditorView } from '@codemirror/view';
import { MapMode, type ChangeDesc } from '@codemirror/state';
import { displayName, type DocumentIndex, type Target } from '../core/model';
import type { NavigationTarget, PreviewReference } from '../core/headings';
import { ContextReader, isPanSurface } from './context-reader';
import { previewCopyText } from './preview-copy';
import { bindPreviewSource, previewSource, renderPreviewMarkdown } from './preview-source';
import { focusMath } from '../core/math-preview';
import { numberedReferencePath } from '../folder-references';
import type ReferenceBuoysPlugin from '../main';
import { bindTouchButton, clamp, iconButton } from './dom';
import { attachFormulaReferenceCopy } from './formula-reference-copy';
import { FormulaMentions } from './formula-mentions';
import { createDetachedEl, isDOMElement, isDOMNode } from './document-dom';

export interface ReferenceOrigin { path: string; from: number; to: number; cm?: EditorView; view?: MarkdownView }
class PreviewRenderComponent extends Component {
  private retired = false;
  unload(): void { if (this.retired) return; this.retired = true; super.unload(); }
  register(cleanup: () => unknown): void { if (this.retired) cleanup(); else super.register(cleanup); }
  addChild<T extends Component>(child: T): T {
    if (this.retired) { child.unload(); return child; }
    return super.addChild(child);
  }
}
interface Preview {
  el: HTMLElement;
  sourceElement: HTMLElement;
  body: HTMLElement;
  context: HTMLElement;
  contextButton: HTMLButtonElement;
  mentionsButton?: HTMLButtonElement;
  mentions?: FormulaMentions;
  reader?: ContextReader;
  readerPath?: string;
  contextIndex?: DocumentIndex;
  bodyReady: boolean;
  component: Component;
  pendingComponent?: PreviewRenderComponent;
  deferredRefresh?: boolean;
  abort: AbortController;
  path: string;
  key: string;
  noteName?: string;
  origin: ReferenceOrigin;
  targetFrom: number;
  pinned: boolean;
  contextOpen: boolean;
  revision: number;
  request: number;
  contentSignature: string;
  nameEl: HTMLElement;
  locationEl: HTMLElement;
  pinButton: HTMLButtonElement;
  jumpButton: HTMLButtonElement;
  target?: NavigationTarget;
  heading: boolean;
  headingFrom?: number;
  mobile: boolean;
  pen: boolean;
  mobilePosition?: { left: number; top: number };
  expanded: boolean;
  collapsed: boolean;
  active: boolean;
  restoreButton?: HTMLButtonElement;
}

export class PreviewManager {
  private cards = new Set<Preview>();
  private transient?: Preview;
  private selecting?: Preview;
  private openTimer?: number;
  private closeTimer?: number;
  private pendingElement?: HTMLElement;
  private z = 1000;
  private disposed = false;
  private openGeneration = 0;
  constructor(private host: ReferenceBuoysPlugin) {}

  queue(element: HTMLElement, ref: PreviewReference, origin: ReferenceOrigin): void {
    if (this.host.isMobile || this.selecting) return;
    this.openGeneration++;
    this.cancelOpen();
    this.cancelClose();
    if (this.transient?.key === ref.key && this.sameSource(this.transient, ref, origin)) {
      this.transient.sourceElement = element;
      this.transient.origin = { ...origin }; return;
    }
    this.pendingElement = element;
    this.openTimer = window.setTimeout(() => {
      this.openTimer = undefined;
      if (element.isConnected && this.pendingElement === element) void this.open(element, ref, origin);
    }, this.host.settings.hoverDelay);
  }
  leaveSource(next?: EventTarget | null, keepOpenForRow?: HTMLElement): void {
    this.openGeneration++;
    this.cancelOpen();
    // Pointer events fire before their compatibility mouse events. A source mouseleave can
    // arrive after the popup's pointerenter; don't schedule a close in that case.
    if (isDOMElement(next) && next.closest('.reflo-preview')) { this.cancelClose(); return; }
    // A right-sidebar dot may be a whole row away from the popup. Let the
    // reader cross that row after opening it, without arming a hover on its title.
    if (this.transient && keepOpenForRow?.contains(this.transient.sourceElement)) { this.cancelClose(); return; }
    this.scheduleClose();
  }
  private cancelOpen(): void { if (this.openTimer !== undefined) window.clearTimeout(this.openTimer); this.openTimer = undefined; this.pendingElement = undefined; }
  private cancelClose(): void { if (this.closeTimer !== undefined) window.clearTimeout(this.closeTimer); this.closeTimer = undefined; }
  private scheduleClose(): void {
    this.cancelClose();
    this.closeTimer = window.setTimeout(() => {
      const card = this.transient;
      if (card && (this.selecting === card || card.el.matches(':hover') || card.el.contains(card.el.ownerDocument.activeElement))) return;
      this.closeTransient();
    }, 280);
  }
  closeTransient(): void { this.openGeneration++; this.cancelOpen(); this.cancelClose(); if (this.transient) this.close(this.transient); }

  resetMobilePreviews(): void {
    this.openGeneration++; this.cancelOpen(); this.cancelClose();
    for (const card of [...this.cards]) if (card.mobile) this.close(card);
  }

  hideForNavigation(): void {
    if (this.transient?.mobile) this.minimize(this.transient);
    else this.closeTransient();
  }

  async open(element: HTMLElement, ref: PreviewReference, origin: ReferenceOrigin, focusPreview = false): Promise<void> {
    const generation = ++this.openGeneration;
    const path = this.targetPath(ref, origin);
    // Resolve before creating a card so a delayed lookup cannot leave a stray
    // mobile restore tab after the reader has switched notes.
    if (ref.kind === 'heading') {
      const index = await this.host.getIndex(path);
      if (ref.headingFrom !== undefined && !this.host.navigationTargets(index, ref.key, ref.headingFrom).length) return;
    }
    else await this.host.referenceTargets(origin.path, ref.key, ref.noteName);
    if (this.disposed || generation !== this.openGeneration || !element.isConnected) return;
    const mobile = this.host.isMobile;
    const pen = mobile && this.host.settings.penReadingMode;
    if (mobile && this.transient?.key === ref.key && this.sameSource(this.transient, ref, origin)) {
      this.transient.origin = { ...origin };
      this.restore(this.transient);
      await this.render(this.transient);
      return;
    }
    const anchor = element.getBoundingClientRect();
    this.closeTransient();
    const doc = element.ownerDocument;
    const el = doc.body.createDiv({ cls: `reflo-preview${mobile ? ' reflo-mobile-preview' : ''}${pen ? ' reflo-pen-preview' : ''}`, attr: { role: 'dialog' } });
    el.setCssStyles({ width: `${this.host.settings.previewWidth}px` });
    el.setCssStyles({ zIndex: String(++this.z) });
    const abort = new AbortController();
    const signal = abort.signal;
    const header = el.createDiv({ cls: 'reflo-preview-header' });
    const identity = header.createDiv({ cls: 'reflo-preview-identity' });
    const titles = identity.createDiv();
    const nameEl = titles.createEl('strong', { text: displayName(ref) });
    nameEl.id = `reflo-preview-title-${this.z}`;
    el.setAttribute('aria-labelledby', nameEl.id);
    const noteName = ref.kind === 'heading' ? undefined : ref.noteName;
    const locationEl = titles.createDiv({ cls: 'reflo-preview-location', text: noteName ?? '本篇笔记' });
    const controls = header.createDiv({ cls: 'reflo-preview-controls' });
    let card: Preview;
    const pinButton = iconButton(controls, mobile ? 'chevron-down' : 'pin', mobile ? '收起预览' : '固定此预览，留在旁边对照', () => mobile ? this.minimize(card) : this.pin(card));
    const jump = () => {
      if (card.target) {
        if (mobile) this.minimize(card);
        const target = card.target.kind === 'heading' && card.target.exact && card.headingFrom !== undefined
          ? { ...card.target, from: card.headingFrom } : card.target;
        void this.host.jump(target, this.host.originForPreview(card.origin), card.path);
        if (!mobile && !card.pinned) this.close(card);
      }
    };
    const jumpButton = iconButton(controls, 'arrow-up-right', '跳到原文并留下返回浮标', jump);
    iconButton(controls, 'x', '关闭预览', () => this.close(card));
    const body = el.createDiv({ cls: 'reflo-preview-body markdown-rendered' });
    const context = el.createDiv({ cls: 'reflo-preview-context markdown-rendered' });
    context.hidden = true;
    context.setAttribute('role', 'region');
    context.setAttribute('aria-label', '原文上下文');
    const footer = el.createDiv({ cls: 'reflo-preview-footer' });
    const mentionsButton = ref.kind === 'equation'
      ? footer.createEl('button', { text: '引用处', cls: 'reflo-text-button reflo-mentions-toggle',
        attr: { type: 'button', 'aria-expanded': 'false' } }) : undefined;
    if (mentionsButton) mentionsButton.hidden = true;
    const contextButton = footer.createEl('button', { text: this.host.settings.showContext ? '收起上下文' : '展开上下文', cls: 'reflo-text-button reflo-context-toggle' });
    const updateContextButton = () => {
      const open = card?.contextOpen ?? this.host.settings.showContext;
      contextButton.textContent = mobile ? (open ? '收起上下文' : '上下文') : (open ? '收起上下文' : '展开上下文');
      contextButton.setAttribute('aria-label', open ? '收起上下文' : '展开上下文');
      contextButton.setAttribute('aria-expanded', String(open));
    };
    if (mobile) {
      jumpButton.className = 'reflo-mobile-jump';
      jumpButton.textContent = '跳转';
      footer.appendChild(jumpButton);
      el.querySelectorAll('[title]').forEach(button => button.removeAttribute('title'));
    }
    contextButton.hidden = true;
    const component = new Component(); component.load();
    card = { el, sourceElement: element, body, context, contextButton, mentionsButton, component, abort, path, noteName, heading: ref.kind === 'heading', key: ref.key, origin: { ...origin },
      headingFrom: ref.kind === 'heading' ? ref.headingFrom : undefined,
      targetFrom: -1, pinned: false, bodyReady: false,
      contextOpen: this.host.settings.showContext, revision: 0, request: 0, contentSignature: '', nameEl, locationEl, pinButton, jumpButton,
      mobile, pen, expanded: false, collapsed: false, active: true };
    updateContextButton();
    this.cards.add(card); this.transient = card;
    doc.addEventListener('selectionchange', () => this.resumeRefresh(card), { signal });
    attachFormulaReferenceCopy(el, { app: this.host.app, sourcePath: () => card.path, destinationPath: () => {
      const active = this.host.app.workspace.getActiveFile();
      return active?.extension.toLowerCase() === 'md' ? active.path : card.origin.path;
    } }, signal);
    mentionsButton?.addEventListener('click', () => {
      if (card.mentions) this.closeMentions(card);
      else void this.openMentions(card);
    }, { signal });
    contextButton.addEventListener('click', () => {
      card.contextOpen = !card.contextOpen;
      updateContextButton();
      void this.render(card);
    }, { signal });
    el.addEventListener('pointerenter', () => this.cancelClose(), { signal });
    el.addEventListener('pointerleave', () => { if (!mobile && !card.pinned) this.scheduleClose(); }, { signal });
    el.addEventListener('focusin', () => this.cancelClose(), { signal });
    el.addEventListener('keydown', event => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        if (card.pen && card.pinned) this.close(card);
        else if (mobile) this.minimize(card);
        else if (this.transient && this.transient !== card) this.closeTransient();
        else { this.close(card); element.focus(); }
      }
    }, { signal });
    el.addEventListener('pointerdown', () => { el.setCssStyles({ zIndex: String(++this.z) }); }, { signal });
    if (mobile) this.enableMobile(card, header);
    else {
      this.enableTextSelection(card);
      this.enableDrag(card, header);
    }
    const outlinePane = ref.kind === 'heading' && ref.headingFrom !== undefined
      ? element.closest('.reflo-outline-pane')?.getBoundingClientRect() : undefined;
    this.position(card, anchor, outlinePane);
    await this.render(card);
    if (this.cards.has(card) && !card.pinned) {
      this.position(card, anchor, outlinePane);
      if (focusPreview) card.el.focus({ preventScroll: true });
    }
  }

  private enableTextSelection(card: Preview): void {
    const { el } = card;
    const signal = card.abort.signal;
    const doc = el.ownerDocument;
    // Clicking read-only text moves keyboard focus out of the source editor.
    // Leave ordinary text selection and its clipboard formats to Chromium.
    el.tabIndex = -1;
    const hasSelection = () => {
      const selection = doc.getSelection();
      return selection && !selection.isCollapsed && el.contains(selection.anchorNode) && el.contains(selection.focusNode);
    };
    el.addEventListener('keydown', event => {
      if (event.key.toLowerCase() === 'c' && (event.ctrlKey || event.metaKey)
        && !event.altKey && !event.shiftKey && hasSelection()) event.stopPropagation();
    }, { signal });
    el.addEventListener('copy', event => {
      const selection = doc.getSelection();
      if (!hasSelection() || !selection?.rangeCount) return;
      event.stopPropagation();
      if (!event.clipboardData) return;
      const range = selection.getRangeAt(0);
      const viewport = card.contextOpen && !card.context.hidden ? card.context : card.body;
      const markdown = previewCopyText(range, viewport);
      if (markdown === undefined) return;
      event.clipboardData.setData('text/plain', markdown);
      event.preventDefault();
    }, { signal });
    el.addEventListener('click', event => {
      if (event.button !== 0 || event.detail !== 1 || event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return;
      const math = isDOMElement(event.target) ? event.target.closest('.reflo-copy-math') : null;
      const selection = doc.getSelection();
      if (!math || !previewSource(math) || !selection?.isCollapsed || math.closest('a, button')) return;
      // Some MathJax outputs consist entirely of CSS glyphs. A click still
      // gives the user a real, copyable selection of that one formula.
      const range = doc.createRange(); range.selectNode(math);
      selection.removeAllRanges(); selection.addRange(range);
    }, { signal });
    el.addEventListener('focusout', event => {
      if (this.transient === card && !el.contains(event.relatedTarget as Node | null)) this.scheduleClose();
    }, { signal });
    let pointerId: number | undefined;
    el.addEventListener('pointerdown', event => {
      const target = event.target;
      if (event.pointerType !== 'mouse' || event.button !== 0 || !isDOMElement(target)
        || !(card.body.contains(target) || card.context.contains(target)) || isPanSurface(target)
        || target.closest('button, input, textarea, select, [contenteditable="true"]')) return;
      pointerId = event.pointerId;
      this.selecting = card;
      this.cancelOpen(); this.cancelClose();
      card.reader?.setSelectionGesture(true);
    }, { signal });
    const finish = (event: Event) => {
      if (pointerId === undefined || ('pointerId' in event && event.pointerId !== pointerId)) return;
      pointerId = undefined;
      if (this.selecting === card) this.selecting = undefined;
      card.reader?.setSelectionGesture(false);
      this.resumeRefresh(card);
      if (this.transient === card && !el.matches(':hover')) this.scheduleClose();
    };
    for (const type of ['pointerup', 'pointercancel']) doc.addEventListener(type, finish, { capture: true, signal });
    doc.defaultView?.addEventListener('blur', finish, { signal });
  }

  private hasSelection(card: Preview): boolean {
    const selection = card.el.ownerDocument.getSelection();
    return this.selecting === card || Boolean(selection && !selection.isCollapsed
      && selection.anchorNode && card.el.contains(selection.anchorNode));
  }
  private resumeRefresh(card: Preview): void {
    if (card.deferredRefresh && this.cards.has(card) && !this.hasSelection(card)) {
      card.deferredRefresh = false;
      void this.render(card);
    }
  }

  private position(card: Preview, anchor: DOMRect, outlinePane?: DOMRect): void {
    if (card.mobile) { this.positionMobile(card); return; }
    const win = card.el.ownerDocument.defaultView!;
    const rect = card.el.getBoundingClientRect();
    const width = Math.min(rect.width, win.innerWidth - 24);
    card.el.setCssStyles({ maxWidth: `${win.innerWidth - 24}px` });
    card.el.setCssStyles({ maxHeight: `${win.innerHeight - 32}px` });
    if (outlinePane) {
      // Keep the outline visible while reading the popup, on either sidebar.
      const leftRoom = outlinePane.left, rightRoom = win.innerWidth - outlinePane.right;
      const left = rightRoom >= leftRoom ? outlinePane.right + 6 : outlinePane.left - width - 6;
      card.el.setCssStyles({ left: `${clamp(left, 12, Math.max(12, win.innerWidth - width - 12))}px` });
      card.el.setCssStyles({ top: `${clamp(anchor.top, 12, Math.max(12, win.innerHeight - rect.height - 12))}px` });
      return;
    }
    const left = clamp(anchor.left, 12, win.innerWidth - width - 12);
    const below = win.innerHeight - anchor.bottom - 14;
    const above = anchor.top - 14;
    if (card.el.classList.contains('has-context')) {
      const preferred = below >= rect.height || below >= above ? anchor.bottom + 9 : anchor.top - rect.height - 9;
      card.el.setCssStyles({ left: `${left}px` });
      card.el.setCssStyles({ top: `${clamp(preferred, 12, Math.max(12, win.innerHeight - rect.height - 12))}px` });
      return;
    }
    let top: number;
    if (rect.height <= below || below >= above) {
      top = anchor.bottom + 9;
      card.el.setCssStyles({ maxHeight: `${Math.max(150, below - 12)}px` });
    } else {
      top = Math.max(12, anchor.top - rect.height - 9);
      card.el.setCssStyles({ maxHeight: `${Math.max(150, above - 12)}px` });
    }
    card.el.setCssStyles({ left: `${left}px` });
    card.el.setCssStyles({ top: `${clamp(top, 12, win.innerHeight - Math.min(rect.height, 180) - 12)}px` });
  }

  private minimize(card: Preview): void {
    // Pinned pen cards have an independent close button, never a hidden restore tab.
    if (!card.mobile || card.pinned || !this.cards.has(card)) return;
    this.openGeneration++;
    this.cancelOpen(); this.cancelClose();
    card.collapsed = true;
    card.el.hidden = true;
    if (card.restoreButton) card.restoreButton.hidden = !card.active;
  }

  private restore(card: Preview): void {
    card.collapsed = false;
    card.active = true;
    card.el.hidden = false;
    if (card.restoreButton) card.restoreButton.hidden = true;
    this.positionMobile(card);
  }

  private positionMobile(card: Preview): void {
    const win = card.el.ownerDocument.defaultView!, viewport = win.visualViewport;
    const width = viewport?.width ?? win.innerWidth, height = viewport?.height ?? win.innerHeight;
    const left = viewport?.offsetLeft ?? 0, top = viewport?.offsetTop ?? 0;
    const bottom = Math.max(0, win.innerHeight - top - height) + 60;
    const cardWidth = card.pen
      ? Math.min(width - 16, width >= 700 ? Math.min(560, Math.max(320, width * .45)) : 460)
      : width - 16;
    card.el.setCssStyles({ width: `${Math.max(0, cardWidth)}px` });
    card.el.setCssStyles({ maxWidth: `${Math.max(0, width - 16)}px` });
    card.el.setCssStyles({ maxHeight: `${Math.max(80, Math.min(height * (card.expanded ? .9 : .62), height - 100))}px` });
    card.el.classList.toggle('is-expanded', card.expanded);
    for (const element of [card.el, card.restoreButton]) if (element) {
      element.setCssProps({ '--reflo-mobile-bottom': `${bottom}px` });
    }
    if (card.restoreButton) card.restoreButton.setCssStyles({ left: `${left + 10}px` });
    card.el.classList.toggle('is-positioned', Boolean(card.mobilePosition));
    if (card.mobilePosition) {
      const rect = card.el.getBoundingClientRect();
      const position = card.mobilePosition;
      position.left = clamp(position.left, left + 8, Math.max(left + 8, left + width - rect.width - 8));
      position.top = clamp(position.top, top + 8, Math.max(top + 8, top + height - rect.height - 68));
      card.el.setCssStyles({ left: `${position.left}px` });
      card.el.setCssStyles({ top: `${position.top}px` });
    } else {
      card.el.setCssStyles({ left: `${left + (width - cardWidth) / 2}px` });
      card.el.style.removeProperty('top');
    }
  }

  private enableMobile(card: Preview, header: HTMLElement): void {
    const doc = card.el.ownerDocument, win = doc.defaultView!, signal = card.abort.signal;
    card.el.querySelectorAll<HTMLButtonElement>('.reflo-preview-controls button, .reflo-preview-footer button')
      .forEach(button => bindTouchButton(button, signal));
    card.restoreButton = doc.body.createEl('button', {
      cls: 'reflo-mobile-preview-tab', text: `${card.nameEl.textContent} ▴`,
      attr: { type: 'button', 'aria-label': `恢复预览：${card.nameEl.textContent}`, 'aria-haspopup': 'dialog' }
    });
    card.restoreButton.hidden = true;
    card.restoreButton.addEventListener('click', () => this.restore(card), { signal });
    bindTouchButton(card.restoreButton, signal);
    doc.addEventListener('pointerdown', event => {
      if (!card.active || card.collapsed || card.pinned || !isDOMNode(event.target)) return;
      if (card.el.contains(event.target) || card.restoreButton?.contains(event.target)) return;
      if (event.target.instanceOf(Element) && event.target.closest('.reflo-reference, .reflo-preview, .reflo-mobile-preview-tab')) return;
      this.minimize(card);
    }, { capture: true, signal });
    const resize = () => this.positionMobile(card);
    win.addEventListener('resize', resize, { signal });
    win.visualViewport?.addEventListener('resize', resize, { signal });
    win.visualViewport?.addEventListener('scroll', resize, { signal });
    if (card.pen) {
      this.enablePenDrag(card, header);
      // Formula expansion and asynchronous image loading can change a dragged
      // card's height. Keep all its controls within the visible viewport.
      const observer = new win.ResizeObserver(() => { if (card.pinned && !card.collapsed) this.positionMobile(card); });
      observer.observe(card.el);
      signal.addEventListener('abort', () => observer.disconnect(), { once: true });
      return;
    }
    let gesture: { id: number; x: number; y: number } | undefined;
    header.addEventListener('pointerdown', event => {
      if (event.button !== 0 || (event.target as Element).closest('button')) return;
      gesture = { id: event.pointerId, x: event.clientX, y: event.clientY };
      header.setPointerCapture(event.pointerId);
    }, { signal });
    header.addEventListener('pointerup', event => {
      if (gesture?.id !== event.pointerId) return;
      const dy = event.clientY - gesture.y, dx = event.clientX - gesture.x;
      gesture = undefined;
      if (Math.abs(dy) < 40 || Math.abs(dy) <= Math.abs(dx)) return;
      if (header.hasPointerCapture(event.pointerId)) header.releasePointerCapture(event.pointerId);
      // Let the touch sequence finish before moving its captured header.
      win.requestAnimationFrame(() => {
        if (!this.cards.has(card) || card.collapsed) return;
        if (dy < 0) { card.expanded = true; this.positionMobile(card); }
        else if (card.expanded) { card.expanded = false; this.positionMobile(card); }
        else this.minimize(card);
      });
    }, { signal });
    header.addEventListener('pointercancel', () => { gesture = undefined; }, { signal });
    header.addEventListener('lostpointercapture', () => { gesture = undefined; }, { signal });
  }

  private enablePenDrag(card: Preview, header: HTMLElement): void {
    const signal = card.abort.signal;
    let gesture: { id: number; x: number; y: number; left: number; top: number; moved: boolean } | undefined;
    const stop = () => {
      if (!gesture) return;
      const id = gesture.id;
      gesture = undefined;
      card.el.classList.remove('is-dragging');
      if (header.hasPointerCapture(id)) header.releasePointerCapture(id);
    };
    header.addEventListener('pointerdown', event => {
      if (gesture) { stop(); return; }
      if (event.button !== 0 || (event.target as Element).closest('button')) return;
      const rect = card.el.getBoundingClientRect();
      gesture = { id: event.pointerId, x: event.clientX, y: event.clientY, left: rect.left, top: rect.top, moved: false };
      event.preventDefault();
      header.setPointerCapture(event.pointerId);
    }, { signal });
    const move = (event: PointerEvent) => {
      if (!gesture || gesture.id !== event.pointerId) return;
      const dx = event.clientX - gesture.x, dy = event.clientY - gesture.y;
      if (!gesture.moved && Math.hypot(dx, dy) < 8) return;
      event.preventDefault();
      gesture.moved = true;
      if (!card.pinned) {
        card.pinned = true;
        card.el.classList.add('is-pinned');
        card.pinButton.remove();
        card.restoreButton?.remove(); card.restoreButton = undefined;
        if (this.transient === card) this.transient = undefined;
        this.cancelOpen(); this.cancelClose();
      }
      card.el.classList.add('is-dragging');
      card.mobilePosition = { left: gesture.left + dx, top: gesture.top + dy };
      this.positionMobile(card);
    };
    header.addEventListener('pointermove', move, { signal });
    header.addEventListener('pointerup', event => {
      if (gesture?.id !== event.pointerId) return;
      move(event); stop();
    }, { signal });
    header.addEventListener('pointercancel', stop, { signal });
    header.addEventListener('lostpointercapture', stop, { signal });
  }

  private pin(card: Preview): void {
    card.pinned = !card.pinned;
    card.el.toggleClass('is-pinned', card.pinned);
    card.pinButton.setAttribute('aria-pressed', String(card.pinned));
    card.pinButton.setAttribute('aria-label', card.pinned ? '取消固定' : '固定此预览，留在旁边对照');
    setIcon(card.pinButton, card.pinned ? 'pin-off' : 'pin');
    if (card.pinned) {
      if (this.transient === card) this.transient = undefined;
      this.cancelClose();
      this.fitPinned(card);
    } else {
      if (this.transient && this.transient !== card) this.close(this.transient);
      this.transient = card;
    }
  }

  private enableDrag(card: Preview, handle: HTMLElement): void {
    handle.addEventListener('pointerdown', event => {
      if (event.button !== 0 || (event.target as HTMLElement).closest('button')) return;
      event.preventDefault();
      if (!card.pinned) this.pin(card);
      const rect = card.el.getBoundingClientRect();
      const dx = event.clientX - rect.left, dy = event.clientY - rect.top;
      handle.setPointerCapture(event.pointerId);
      const move = (e: PointerEvent) => {
        const win = card.el.ownerDocument.defaultView!;
        card.el.setCssStyles({ left: `${clamp(e.clientX - dx, 8, win.innerWidth - card.el.offsetWidth - 8)}px` });
        card.el.setCssStyles({ top: `${clamp(e.clientY - dy, 8, win.innerHeight - card.el.offsetHeight - 8)}px` });
      };
      const stop = () => { this.fitPinned(card); handle.removeEventListener('pointermove', move); handle.removeEventListener('pointerup', stop); handle.removeEventListener('lostpointercapture', stop); };
      handle.addEventListener('pointermove', move, { signal: card.abort.signal });
      handle.addEventListener('pointerup', stop, { once: true, signal: card.abort.signal });
      handle.addEventListener('lostpointercapture', stop, { once: true, signal: card.abort.signal });
    }, { signal: card.abort.signal });
  }

  private async render(card: Preview): Promise<void> {
    const request = ++card.request;
    let index = card.heading ? await this.host.getIndex(card.path) : undefined;
    const candidates: Array<{ path: string; target: NavigationTarget }> = card.heading
      ? this.host.navigationTargets(index, card.key, card.headingFrom).map(target => ({ path: card.path, target }))
      : await this.host.referenceTargets(card.origin.path, card.key, card.noteName);
    if (!this.cards.has(card) || request !== card.request) return;
    const chosen = candidates.length === 1 ? candidates[0]
      : card.el.dataset.chosen === 'true' ? candidates.find(c => c.path === card.path && c.target.from === card.targetFrom) : undefined;
    if (chosen && !card.heading) index = await this.host.getIndex(chosen.path);
    if (!this.cards.has(card) || request !== card.request) return;
    if (card.mentionsButton) card.mentionsButton.hidden = chosen?.target.kind !== 'equation';
    if (card.mentions && (!chosen || chosen.path !== card.path || chosen.target.from !== card.targetFrom)) this.closeMentions(card);
    if (chosen) card.mentions?.updateTargetFrom(chosen.target.from);
    const contextIndex = chosen && card.contextOpen ? index : undefined;
    // In the reader the heading is the anchor. Its section body belongs to the
    // following pages, including subsections and the next chapter.
    const markdown = (target: NavigationTarget) => target.kind === 'heading' && contextIndex
      ? contextIndex.source.slice(target.focus.from, target.focus.to) : target.markdown;
    // Source positions change while typing above a target; its visible content
    // does not. Only the ambiguous chooser needs positions in its signature.
    const signature = JSON.stringify([chosen?.path ?? card.path,
      (chosen ? [chosen] : candidates).map(({ path, target: t }) => [path, chosen ? null : t.from, markdown(t), t.caption, t.heading]),
      Boolean(contextIndex && chosen?.target.math)]);
    if (signature === card.contentSignature) {
      card.pendingComponent?.unload(); card.pendingComponent = undefined;
      card.revision++;
      if (chosen) { card.path = chosen.path; card.target = chosen.target; card.targetFrom = chosen.target.from; }
      card.contextIndex = contextIndex;
      if (card.bodyReady) await this.updateReader(card);
      return;
    }
    const contextChanged = Boolean(card.contextIndex) !== card.contextOpen;
    if (card.bodyReady && !contextChanged && this.hasSelection(card)) {
      card.deferredRefresh = true;
      // Context outside the selection may still follow edits while the selected
      // target stays copyable until the reader releases their selection.
      if (chosen && chosen.path === card.path && contextIndex && card.reader) {
        card.target = chosen.target; card.targetFrom = chosen.target.from;
        card.contextIndex = contextIndex;
        await this.updateReader(card);
      }
      return;
    }
    card.deferredRefresh = false;
    card.pendingComponent?.unload(); card.pendingComponent = undefined;
    const retainReader = Boolean(card.reader && contextIndex && chosen?.path === card.readerPath);
    if (!retainReader) { card.reader?.destroy(); card.reader = undefined; }
    card.contextIndex = contextIndex;
    if (!contextIndex) this.setContextSize(card, false);
    else if (card.heading && card.bodyReady) this.setContextSize(card, true);
    const revision = ++card.revision;
    const body = retainReader || card.heading ? createDetachedEl(card.body.ownerDocument, 'div') : card.body;
    body.className = card.body.className;
    const component = new PreviewRenderComponent(); component.load();
    card.pendingComponent = component;
    const current = () => revision === card.revision && request === card.request && this.cards.has(card);
    const discard = () => { component.unload(); if (card.pendingComponent === component) card.pendingComponent = undefined; };
    if (!retainReader) {
      card.contentSignature = '';
      card.bodyReady = false;
      card.component.unload(); card.component = component;
      if (body === card.body) body.empty();
      else { card.body.replaceWith(body); card.body = body; }
      card.context.empty(); card.context.hidden = true;
    }
    card.contextButton.hidden = !chosen;
    if (card.heading && !card.mobile) card.contextButton.parentElement!.hidden = !chosen;
    card.target = undefined;
    card.jumpButton.disabled = true;
    if (!candidates.length) {
      card.locationEl.textContent = card.heading ? card.path.replace(/\.md$/, '') : card.noteName ?? '本篇笔记';
      body.createDiv({ cls: 'reflo-empty-icon', text: '∅' });
      body.createEl('strong', { text: card.heading ? '未找到这个章节' : '未找到这个编号' });
      const hint = card.noteName ? `请检查同文件夹内的笔记「${card.noteName}」及其中的编号。` : '请检查当前笔记中的编号和目标标记。';
      body.createEl('p', { text: card.heading ? '检查笔记路径和章节标题是否正确，或目标是否已被删除。' : hint, cls: 'reflo-muted' });
      card.contentSignature = signature; card.pendingComponent = undefined;
      return;
    }
    if (!chosen) {
      card.locationEl.textContent = `${candidates.length} 个同名编号`;
      body.createEl('p', { text: '找到多个同号目标，请选择本次要查看的位置。', cls: 'reflo-muted' });
      for (const { path, target: option } of candidates) {
        const button = body.createEl('button', { cls: 'reflo-candidate' });
        const note = path === card.origin.path ? '' : `${path.replace(/\.md$/, '')} · `;
        button.createEl('strong', { text: `${note}${option.heading} · 第 ${option.line + 1} 行` });
        button.createSpan({ text: (option.caption || option.math || option.markdown).replace(/\s+/g, ' ').slice(0, 100) });
        button.addEventListener('click', () => {
          card.path = path; card.targetFrom = option.from; card.el.dataset.chosen = 'true'; card.contentSignature = ''; void this.render(card);
        }, { signal: card.abort.signal });
      }
      card.contentSignature = signature; card.pendingComponent = undefined;
      return;
    }
    const target = chosen.target;
    card.path = chosen.path; card.target = target; card.targetFrom = target.from;
    card.jumpButton.disabled = false;
    card.nameEl.textContent = displayName(target);
    const location = `${card.path !== card.origin.path ? card.path.split('/').at(-1)!.replace(/\.md$/, '') + ' · ' : ''}${target.heading}`;
    card.locationEl.textContent = card.heading ? card.path.replace(/\.md$/, '') : `${location}${(target.tagCount ?? 0) > 1 ? ' · 完整公式组' : ''}`;
    try {
      if (target.math !== undefined) {
        const focused = contextIndex ? undefined : focusMath(target.math, target.label);
        if (focused) card.locationEl.textContent = `${location} · 公式节选`;
        await loadMathJax();
        if (!current()) { discard(); return; }
        const math = focused?.math ?? target.math;
        const delimiter = index?.source[target.from] === '$' && !index.source.startsWith('$$', target.from) ? '$' : '$$';
        const raw = delimiter + target.math + delimiter;
        const appendMath = (tex: string) => {
          const rendered = renderMath(tex, true);
          bindPreviewSource(rendered, raw, 'math');
          body.appendChild(rendered);
        };
        appendMath(math);
        await finishRenderMath();
        if (!current()) { discard(); return; }
        // A custom macro can have effects the conservative row reader cannot
        // predict. Always recover the original formula if its excerpt fails.
        if (math !== target.math && body.querySelector('mjx-merror, [data-mjx-error]')) {
          body.empty(); appendMath(target.math);
          card.locationEl.textContent = `${location} · 完整公式组`;
          await finishRenderMath();
          if (!current()) { discard(); return; }
        }
        body.scrollTop = 0; body.scrollLeft = 0;
        if ((target.tagCount ?? 0) > 1) highlightMathRow(body, target as Target);
      } else {
        const bodyMarkdown = markdown(target);
        await renderPreviewMarkdown(this.host.app, bodyMarkdown, body, card.path, component,
          { index, span: { from: target.from, to: target.from + bodyMarkdown.length } });
        if (!current()) { discard(); return; }
        const contentTarget = target.kind === 'heading' || target.kind === 'definition' || target.kind === 'theorem';
        if (!contentTarget || target.caption) {
          const caption = body.createDiv({ cls: 'reflo-object-caption' });
          if (!contentTarget) {
            const label = caption.createEl('strong', { text: displayName(target) });
            if (target.definition && index) bindPreviewSource(label, index.source.slice(target.definition.from, target.definition.to), 'reference');
          }
          if (target.caption) {
            const description = caption.createDiv();
            await renderPreviewMarkdown(this.host.app, target.caption, description, card.path, component);
          }
        }
      }
    } catch (error) {
      console.error('Reference Buoys: preview rendering failed', error);
      if (current()) {
        body.empty();
        body.createEl('p', { text: '这个内容暂时无法渲染，仍可跳到原文查看。', cls: 'reflo-muted' });
        body.createEl('pre', { text: target.math ?? markdown(target) });
      }
    }
    if (!current()) { discard(); return; }
    if (retainReader) {
      if (this.hasSelection(card)) { discard(); card.deferredRefresh = true; return; }
      const previous = card.component;
      card.reader!.replaceTarget(body);
      card.body = body; card.component = component;
      previous.unload();
    }
    card.pendingComponent = undefined;
    card.contentSignature = signature;
    card.bodyReady = true;
    await this.updateReader(card);
  }

  private async updateReader(card: Preview): Promise<void> {
    const index = card.contextIndex;
    this.setContextSize(card, Boolean(index));
    if (card.reader && card.readerPath === card.path && index && card.target) {
      await card.reader.update(index, card.target.kind === 'heading' ? card.target.focus : card.target);
      return;
    }
    card.reader?.destroy(); card.reader = undefined;
    card.context.empty(); card.context.hidden = true;
    if (!index || !card.target) return;
    const anchor = card.target.kind === 'heading' ? card.target.focus : card.target;
    const reader = new ContextReader(this.host.app, card.context, card.body, index, anchor, card.path);
    card.reader = reader; card.readerPath = card.path;
    try { await reader.open(); }
    catch (error) {
      if (card.reader !== reader) return;
      console.error('Reference Buoys: context rendering failed', error);
      reader.destroy(); card.reader = undefined;
      card.context.hidden = false;
      card.context.createEl('p', { text: '上下文暂时无法渲染，请收起后重试。', cls: 'reflo-muted' });
    }
  }

  private setContextSize(card: Preview, open: boolean): void {
    if (card.el.classList.contains('has-context') === open) return;
    const win = card.el.ownerDocument.defaultView!;
    const rect = card.el.getBoundingClientRect();
    if (open) {
      const height = Math.max(rect.height, Math.min(560, Math.max(330, rect.height + 160)));
      card.el.setCssProps({ '--reflo-reading-height': `${height}px` });
      if (!card.mobile) {
        card.el.setCssStyles({ maxHeight: `${win.innerHeight - 24}px` });
        card.el.setCssStyles({ top: `${clamp(rect.top, 12, Math.max(12, win.innerHeight - height - 12))}px` });
      }
    } else if (!card.mobile) {
      // A long section can fill the available space as soon as it is restored.
      card.el.setCssStyles({ maxHeight: `${Math.max(120, win.innerHeight - rect.top - 12)}px` });
    }
    card.el.classList.toggle('has-context', open);
    if (card.mobile) this.positionMobile(card);
  }

  private targetPath(ref: PreviewReference, origin: ReferenceOrigin): string {
    if (ref.kind !== 'heading') return numberedReferencePath(origin.path, ref.noteName) ?? '';
    // Outline positions refer to an already resolved vault file. Looking that
    // path up as a wikilink again could select another note with the same name.
    if (ref.headingFrom !== undefined) return ref.linkpath || origin.path;
    return this.host.headingPath(ref.linkpath, origin.path) ?? '';
  }

  private async openMentions(card: Preview): Promise<void> {
    const target = card.target;
    if (target?.kind !== 'equation' || !card.mentionsButton || card.mentions) return;
    const panel = createDetachedEl(card.el.ownerDocument, 'div');
    panel.className = 'reflo-mentions-panel';
    card.mentionsButton.parentElement!.before(panel);
    card.el.classList.add('has-mentions');
    card.mentionsButton.setAttribute('aria-expanded', 'true');
    card.mentionsButton.textContent = '返回预览';
    const mentions = new FormulaMentions(panel, {
      getIndex: path => this.host.getIndex(path, false),
      siblingMarkdownPaths: path => this.host.siblingMarkdownPaths(path),
      followMention: async hit => {
        const success = await this.host.jump({ kind: 'mention', mention: hit }, this.host.originForPreview(card.origin), hit.path);
        if (success && this.cards.has(card)) {
          if (card.mobile) this.minimize(card);
          else if (!card.pinned) this.close(card);
        }
        return success;
      }
    }, { path: card.path, key: target.key, label: target.label, from: target.from },
    { sourcePath: card.origin.path });
    card.mentions = mentions;
    await mentions.open();
    if (!this.cards.has(card) || card.mentions !== mentions) return;
    if (card.mobile) this.positionMobile(card);
    else if (card.pinned) this.fitPinned(card);
    else {
      this.position(card, card.sourceElement.getBoundingClientRect());
      const remaining = card.el.ownerDocument.defaultView!.innerHeight - card.el.getBoundingClientRect().top - 12;
      card.el.setCssStyles({ maxHeight: `${Math.max(120, remaining)}px` });
    }
  }

  private closeMentions(card: Preview): void {
    if (!card.mentions) return;
    card.mentions.destroy(); card.mentions = undefined;
    card.el.querySelector(':scope > .reflo-mentions-panel')?.remove();
    card.el.classList.remove('has-mentions');
    card.mentionsButton!.textContent = '引用处';
    card.mentionsButton!.setAttribute('aria-expanded', 'false');
  }
  private sameSource(card: Preview, ref: PreviewReference, origin: ReferenceOrigin): boolean {
    return ref.kind === 'heading' ? card.path === this.targetPath(ref, origin) && card.headingFrom === ref.headingFrom
      : card.origin.path === origin.path && card.noteName === ref.noteName;
  }
  mapPositions(path: string, changes: ChangeDesc, source?: string): void {
    for (const card of this.cards) {
      if (card.origin.path === path) {
        card.origin.from = changes.mapPos(card.origin.from, 1);
        card.origin.to = changes.mapPos(card.origin.to, -1);
      }
      if (card.path === path && card.targetFrom >= 0) card.targetFrom = changes.mapPos(card.targetFrom, 1);
      if (card.path === path) card.reader?.mapPositions(changes, source);
      if (card.path === path && card.headingFrom !== undefined && card.headingFrom >= 0) {
        card.headingFrom = changes.mapPos(card.headingFrom, 1, MapMode.TrackAfter) ?? -1;
      }
    }
  }
  refresh(path?: string): void {
    for (const card of this.cards) if (!path || card.path === path || card.origin.path === path) void this.render(card);
  }
  setActivePath(path?: string): void {
    this.openGeneration++;
    for (const card of this.cards) {
      // A dragged card is a temporary comparison surface across reading tabs.
      // Its jump action still records the reader's current note and position.
      card.active = (card.pen && card.pinned) || card.origin.path === path || card.path === path;
      if (card.mobile && !card.active) this.minimize(card);
      card.el.hidden = !card.active || card.collapsed;
      if (card.restoreButton) card.restoreButton.hidden = !card.active || !card.collapsed;
    }
  }
  rename(from: string, to: string): void {
    for (const card of this.cards) {
      if (card.origin.path === from) card.origin.path = to;
      const destination = card.heading ? (card.path === from ? to : card.path)
        : numberedReferencePath(card.origin.path, card.noteName) ?? '';
      if (card.path !== destination || card.path === from) {
        card.path = destination;
        card.request++; card.revision++; card.contentSignature = '';
        card.target = undefined; card.targetFrom = -1; card.jumpButton.disabled = true;
        delete card.el.dataset.chosen;
      }
    }
  }
  private fitPinned(card: Preview): void {
    const win = card.el.ownerDocument.defaultView!, rect = card.el.getBoundingClientRect();
    card.el.setCssStyles({ maxWidth: `${Math.max(300, win.innerWidth - rect.left - 12)}px` });
    card.el.setCssStyles({ maxHeight: `${Math.max(120, win.innerHeight - rect.top - 12)}px` });
  }
  private close(card: Preview): void {
    if (!this.cards.delete(card)) return;
    if (this.selecting === card) this.selecting = undefined;
    this.closeMentions(card);
    card.reader?.destroy(); card.reader = undefined;
    card.revision++; card.abort.abort(); card.pendingComponent?.unload(); card.component.unload(); card.el.remove();
    card.restoreButton?.remove();
    if (this.transient === card) this.transient = undefined;
  }
  destroy(): void {
    this.disposed = true; this.cancelOpen(); this.cancelClose();
    for (const card of [...this.cards]) this.close(card);
  }
}

export function highlightMathRow(container: HTMLElement, target: Target): void {
  const normal = (text: string | null) => (text ?? '').replace(/[()（）\s]/g, '');
  const labelCells = [...container.querySelectorAll<HTMLElement>('mjx-labels mjx-mtd, .mjx-label mjx-mtd')];
  // Older renderers can leave the label inside the body row. In CHTML the
  // first body cell is actual math, so do not mistake it for a tag.
  labelCells.push(...[...container.querySelectorAll<HTMLElement>('mjx-mlabeledtr > mjx-mtd:first-child')]
    .filter(cell => !cell.closest('mjx-mtable')?.querySelector(':scope > mjx-labels, :scope > .mjx-label')));
  const label = labelCells.find(el => normal(mathText(el)) === target.label);
  if (label) {
    label.classList.add('reflo-math-focus');
    const mathTable = label.closest('mjx-mtable');
    const inlineRow = label.parentElement;
    if (inlineRow?.tagName.toLowerCase() === 'mjx-mlabeledtr') {
      inlineRow.classList.add('reflo-math-focus');
    } else if (mathTable) {
      // CHTML combines consecutive unnumbered rows into one label spacer.
      // Pair actual label cells only with direct labeled body rows in this table.
      const labels = [...mathTable.querySelectorAll<HTMLElement>('mjx-labels mjx-mtd, .mjx-label mjx-mtd')]
        .filter(cell => cell.closest('mjx-mtable') === mathTable && normal(mathText(cell)) !== '');
      const rows = [...mathTable.querySelectorAll<HTMLElement>(':scope > mjx-table > mjx-itable > mjx-mlabeledtr')];
      const position = labels.indexOf(label);
      if (position >= 0 && labels.length === rows.length) rows[position].classList.add('reflo-math-focus');
    }
    return;
  }
  // MathJax versions use different table markup. At minimum emphasize the exact rendered tag.
  const leaf = [...container.querySelectorAll<HTMLElement>('mjx-mtext, mjx-mrow')]
    .filter(el => normal(mathText(el)) === target.label).sort((a, b) => a.children.length - b.children.length)[0];
  leaf?.classList.add('reflo-math-focus');
}

export function mathText(element: Element): string {
  // MathJax CHTML draws glyphs with ::before, so textContent is often empty.
  const glyphs = [...element.querySelectorAll('mjx-c')];
  if (!glyphs.length) return element.textContent ?? '';
  return glyphs.map(glyph => {
    const code = [...glyph.classList].map(name => /^mjx-c([0-9a-f]+)$/i.exec(name)?.[1]).find(Boolean)
      ?? glyph.getAttribute('data-c');
    if (!code) return glyph.textContent ?? '';
    const value = parseInt(code, 16);
    return Number.isFinite(value) && value <= 0x10ffff ? String.fromCodePoint(value) : '';
  }).join('');
}
