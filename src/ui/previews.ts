import { type MarkdownView, Component, finishRenderMath, loadMathJax, Notice, renderMath, setIcon } from 'obsidian';
import type { EditorView } from '@codemirror/view';
import { MapMode, type ChangeDesc } from '@codemirror/state';
import { displayName, type DocumentIndex, type Target } from '../core/model';
import type { NavigationTarget, PreviewReference } from '../core/headings';
import { ContextReader, isPanSurface, type ReaderPosition } from './context-reader';
import { t } from '../i18n';
import { previewCopyText } from './preview-copy';
import { passageAt } from './reading-position';
import { bindPreviewSource, previewLink, previewSource, renderPreviewMarkdown } from './preview-source';
import { focusMath } from '../core/math-preview';
import { numberedReferencePath } from '../folder-references';
import type ReferenceBuoysPlugin from '../main';
import { bindTouchButton, clamp, iconButton } from './dom';
import { attachFormulaReferenceCopy } from './formula-reference-copy';
import { FormulaMentions } from './formula-mentions';
import type { FormulaMention, FormulaMentionScope } from '../core/formula-mentions';
import { createDetachedEl, isDOMElement } from './document-dom';
import { MobilePreviewLayout } from './mobile-preview-layout';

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
interface Location {
  path: string;
  sourcePath: string;
  key: string;
  noteName?: string;
  heading: boolean;
  headingFrom?: number;
  targetFrom: number;
  hit?: FormulaMention;
  contextOpen: boolean;
}
interface Bookmark extends Location {
  title: string;
  height?: string;
  width?: string;
  maxHeight?: string;
  chosen?: boolean;
  left?: number;
  top?: number;
  reader?: ReaderPosition;
  mentions?: { scope: FormulaMentionScope; top: number };
}
interface NestedHover { parent: Preview; element: HTMLElement; timer?: number }
interface Preview extends Location {
  parent?: Preview;
  child?: Preview;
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
  stale?: boolean;
  component: Component;
  pendingComponent?: PreviewRenderComponent;
  deferredRefresh?: boolean;
  abort: AbortController;
  past: Bookmark[];
  future: Bookmark[];
  back: HTMLButtonElement;
  forward: HTMLButtonElement;
  updateContextButton: () => void;
  restoring?: Bookmark;
  origin: ReferenceOrigin;
  pinned: boolean;
  revision: number;
  request: number;
  contentSignature: string;
  nameEl: HTMLElement;
  locationEl: HTMLElement;
  pinButton: HTMLButtonElement;
  jumpButton: HTMLButtonElement;
  target?: NavigationTarget;
  mobile: boolean;
  pen: boolean;
  layout?: MobilePreviewLayout;
}

interface SavedView {
  owner: Preview;
  holder: HTMLElement;
  body: HTMLElement;
  context: HTMLElement;
  component: Component;
  target: NavigationTarget;
  reader?: ContextReader;
  contextIndex?: DocumentIndex;
  panel: HTMLElement | null;
  mentions?: FormulaMentions;
  location: string;
  signature: string;
  top: number;
  left: number;
}

export class PreviewManager {
  private cards = new Set<Preview>();
  private transient?: Preview;
  private nested?: NestedHover;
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
    this.cancelNested();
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
      this.closeTimer = undefined;
      // A child is a sibling in the DOM. Keep its ancestors while crossing
      // the gap, reading, selecting text or using the keyboard in any layer.
      for (const root of this.cards) {
        if (root.parent || (root.pinned && !root.child)) continue;
        let card: Preview | undefined = root;
        while (card.child) card = card.child;
        while (card && !card.pinned) {
          if (this.selecting === card || card.el.matches(':hover') ||
              card.el.contains(card.el.ownerDocument.activeElement) ||
              (card.parent && card.sourceElement.matches(':hover'))) break;
          const parent: Preview | undefined = card.parent;
          this.close(card);
          card = parent;
        }
      }
    }, this.hasChildren() ? 460 : 280);
  }
  private hasChildren(): boolean { return [...this.cards].some(c => c.parent); }

  closeTransient(): void {
    this.openGeneration++; this.cancelOpen(); this.cancelClose(); this.cancelNested();
    if (this.transient) this.close(this.transient);
    for (const c of this.cards) if (c.child) this.close(c.child);
  }

  /** Dwell starts on an actual mouse move. Layout, lazy rendering and a
   * stationary pointer over a scrolling page must never grow a new chain. */
  private enableNested(card: Preview): void {
    const { el } = card, signal = card.abort.signal;
    el.addEventListener('pointermove', event => {
      if (event.pointerType !== 'mouse' || event.buttons || this.selecting || card.mentions) return;
      const link = isDOMElement(event.target) ? event.target.closest<HTMLElement>('.reflo-preview-link') : null;
      if (!link || this.nested?.element === link || card.child?.sourceElement === link || !card.bodyReady) return;
      const ref = previewLink(link);
      if (!ref || this.hasSelection(card)) return;
      this.cancelNested();
      const pending: NestedHover = { parent: card, element: link };
      this.nested = pending;
      pending.timer = window.setTimeout(() => {
        if (this.nested !== pending) return;
        if (!this.canPreview(pending)) { this.cancelNested(); return; }
        void this.open(link, ref, card.origin, false, undefined, pending)
          .finally(() => { if (this.nested === pending) this.cancelNested(); });
      }, Math.max(650, this.host.settings.hoverDelay + 300));
    }, { signal });
    el.addEventListener('pointerout', event => {
      if (this.nested?.parent === card && event.target === this.nested.element) this.cancelNested();
      if (card.child && event.target === card.child.sourceElement) this.scheduleClose();
    }, { signal });
    const clear = () => this.clearChildren(card);
    el.addEventListener('pointerdown', clear, { signal, capture: true });
    el.addEventListener('wheel', clear, { signal, passive: true });
    el.addEventListener('scroll', event => {
      if (event.target === card.context || event.target === card.body) clear();
    }, { signal, capture: true });
  }

  private canPreview(pending: NestedHover): boolean {
    const { element, parent } = pending;
    return this.nested === pending && this.cards.has(parent) && !parent.mobile && !parent.mentions &&
      parent.el.contains(element) && element.matches(':hover') && !this.hasSelection(parent);
  }

  private cancelNested(): void {
    if (this.nested?.timer !== undefined) window.clearTimeout(this.nested.timer);
    this.nested = undefined;
  }

  private clearChildren(card: Preview): void {
    if (this.nested?.parent === card) this.cancelNested();
    if (card.child) this.close(card.child);
  }

  private detach(card: Preview): void {
    if (!card.parent) return;
    card.parent.child = undefined;
    card.parent = undefined;
    card.sourceElement.classList.remove('reflo-nested-source');
    card.el.classList.remove('reflo-nested-preview');
  }

  /** Escape steps out one level even if focus never left the editor. */
  escape(): void {
    if (this.nested) { this.cancelNested(); return; }
    const child = [...this.cards].reverse().find(c => c.parent && !c.child);
    if (child) {
      const focus = child.el.contains(child.el.ownerDocument.activeElement);
      this.close(child);
      if (focus) child.sourceElement.focus({ preventScroll: true });
    } else this.closeTransient();
  }

  resetMobilePreviews(): void {
    this.openGeneration++; this.cancelOpen(); this.cancelClose();
    for (const card of [...this.cards]) if (card.mobile) this.close(card);
  }

  usesPath(path: string): boolean {
    for (const c of this.cards) if (c.path === path || c.sourcePath === path || c.origin.path === path || c.hit?.targetPath === path) return true;
    return false;
  }

  async showMentions(element: HTMLElement, target: Target, path: string, origin: ReferenceOrigin): Promise<void> {
    await this.open(element, target, origin, false, { target, path });
  }

  async open(element: HTMLElement, ref: PreviewReference, origin: ReferenceOrigin, focusPreview = false,
    reverse?: { target: Target; path: string }, nested?: NestedHover): Promise<void> {
    const generation = nested ? this.openGeneration : ++this.openGeneration;
    const sourcePath = nested?.parent.path ?? reverse?.path ?? origin.path;
    const path = reverse?.path ?? this.targetPath(ref, { path: sourcePath });
    const valid = () => !this.disposed && element.isConnected && generation === this.openGeneration
      && (!nested || this.canPreview(nested));
    // A delayed lookup must not open a card after the reader moves on.
    try {
      if (ref.kind === 'heading') {
        const index = await this.host.getIndex(path);
        if (ref.headingFrom !== undefined && !this.host.navigationTargets(index, ref.key, ref.headingFrom).length) return;
      }
      else await this.host.referenceTargets(sourcePath, ref.key, ref.noteName);
    } catch {
      if (valid()) {
        new Notice(t('暂时无法读取目标笔记，请重试。', 'Could not read the target note. Please try again.'));
      }
      return;
    }
    if (!valid()) return;
    const mobile = this.host.isMobile;
    const pen = mobile && this.host.settings.penReadingMode;
    if (!reverse && mobile && this.transient?.key === ref.key && this.sameSource(this.transient, ref, origin)) {
      this.transient.origin = { ...origin };
      this.transient.sourceElement = element;
      await this.render(this.transient);
      return;
    }
    const anchor = element.getBoundingClientRect();
    if (nested) {
      if (nested.parent.child) this.close(nested.parent.child);
      this.cancelClose();
    } else this.closeTransient();
    const doc = element.ownerDocument;
    const el = doc.body.createDiv({ cls: `reflo-preview${mobile ? ' reflo-mobile-preview' : ''}${pen ? ' reflo-pen-preview' : ''}`, attr: { role: 'dialog' } });
    if (!mobile) el.setCssStyles({ width: `${this.host.settings.previewWidth}px` });
    el.setCssStyles({ zIndex: String(++this.z) });
    const abort = new AbortController();
    const signal = abort.signal;
    const header = el.createDiv({ cls: 'reflo-preview-header' });
    let card: Preview;
    const nav = header.createDiv({ cls: 'reflo-history' });
    nav.hidden = true;
    const back = iconButton(nav, 'chevron-left', t('后退', 'Back'), () => this.travel(card, false));
    const forward = iconButton(nav, 'chevron-right', t('前进', 'Forward'), () => this.travel(card, true));
    back.addClass('reflo-history-back'); forward.addClass('reflo-history-forward');
    const identity = header.createDiv({ cls: 'reflo-preview-identity' });
    const titles = identity.createDiv();
    const nameEl = titles.createEl('strong', { text: displayName(ref) });
    nameEl.id = `reflo-preview-title-${this.z}`;
    el.setAttribute('aria-labelledby', nameEl.id);
    const noteName = ref.kind === 'heading' ? undefined : ref.noteName;
    const locationEl = titles.createDiv({ cls: 'reflo-preview-location', text: noteName ?? t('本篇笔记', 'Current note') });
    const controls = header.createDiv({ cls: 'reflo-preview-controls' });
    const pinButton = mobile
      ? iconButton(controls, 'maximize-2', t('放大预览', 'Expand preview'), () => card.layout?.toggleExpanded())
      : iconButton(controls, 'pin', t('固定此预览，留在旁边对照', 'Pin this preview for comparison'), () => this.pin(card));
    const jump = (event: MouseEvent) => {
      if (card.target) {
        const target = card.target.kind === 'heading' && card.target.exact && card.headingFrom !== undefined
          ? { ...card.target, from: card.headingFrom } : card.target;
        // Measure on demand. Horizontal panning, the citations list and the
        // reader's initial automatic centering never change the destination.
        const passage = card.mentions || (!mobile && event.shiftKey) ? undefined : card.reader ? card.reader.passage()
          : card.body.scrollTop >= 12 && target.math === undefined
            ? passageAt(card.body, target.markdown, target.from,
              card.body.getBoundingClientRect().top + card.body.clientHeight / 2) : undefined;
        void this.host.jump(passage ?? (card.hit ? { kind: 'mention', mention: card.hit } : target),
          this.host.originForPreview(card.origin), card.path);
        if (!card.pinned) this.closeBranch(card);
      }
    };
    const jumpButton = iconButton(controls, 'arrow-up-right', t('跳到原文并留下返回浮标', 'Jump to source and leave a return buoy'), jump);
    const closeButton = iconButton(controls, 'x', t('关闭预览', 'Close preview'), () => {
      if (this.transient === card) this.closeTransient();
      else this.close(card);
    });
    if (mobile) closeButton.addClass('reflo-mobile-close');
    const body = el.createDiv({ cls: 'reflo-preview-body markdown-rendered' });
    const context = this.createContext(doc);
    el.appendChild(context);
    const footer = el.createDiv({ cls: 'reflo-preview-footer' });
    const mentionsButton = footer.createEl('button', { text: t('引用处', 'Citations'), cls: 'reflo-text-button reflo-mentions-toggle',
      attr: { type: 'button', 'aria-expanded': 'false' } });
    mentionsButton.hidden = true;
    const contextButton = footer.createEl('button', { text: this.host.settings.showContext ? t('收起上下文', 'Collapse context') : t('展开上下文', 'Expand context'), cls: 'reflo-text-button reflo-context-toggle' });
    const updateContextButton = () => {
      const open = card?.contextOpen ?? this.host.settings.showContext;
      contextButton.textContent = mobile ? (open ? t('收起上下文', 'Collapse context') : t('上下文', 'Context')) : (open ? t('收起上下文', 'Collapse context') : t('展开上下文', 'Expand context'));
      contextButton.setAttribute('aria-label', open ? t('收起上下文', 'Collapse context') : t('展开上下文', 'Expand context'));
      contextButton.setAttribute('aria-expanded', String(open));
    };
    if (mobile) {
      jumpButton.className = 'reflo-mobile-jump';
      jumpButton.textContent = t('跳转', 'Jump');
      footer.appendChild(jumpButton);
      el.querySelectorAll('[title]').forEach(button => button.removeAttribute('title'));
    }
    contextButton.hidden = true;
    const component = new Component(); component.load();
    card = { el, sourceElement: element, body, context, contextButton, mentionsButton, component, abort, path, noteName, heading: ref.kind === 'heading', key: ref.key, origin: { ...origin },
      headingFrom: ref.kind === 'heading' ? ref.headingFrom : undefined,
      targetFrom: reverse?.target.from ?? -1, pinned: false, bodyReady: false,
      sourcePath, past: [], future: [], back, forward, updateContextButton,
      contextOpen: this.host.settings.showContext, revision: 0, request: 0, contentSignature: '', nameEl, locationEl, pinButton, jumpButton,
      mobile, pen };
    if (reverse) card.el.dataset.chosen = 'true';
    updateContextButton();
    this.cards.add(card);
    if (nested) {
      card.parent = nested.parent;
      nested.parent.child = card;
      element.classList.add('reflo-nested-source');
      el.classList.add('reflo-nested-preview');
      this.cancelNested();
    } else this.transient = card;
    this.enableHistory(card);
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
    el.addEventListener('pointerenter', () => {
      this.cancelClose();
      if (card.child) this.scheduleClose();
    }, { signal });
    el.addEventListener('pointerleave', () => { if (!mobile && (!card.pinned || card.child)) this.scheduleClose(); }, { signal });
    el.addEventListener('focusin', () => this.cancelClose(), { signal });
    el.addEventListener('keydown', event => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        if (mobile) this.close(card);
        else if (this.nested || this.hasChildren()) this.escape();
        else if (this.transient && this.transient !== card) this.closeTransient();
        else { this.close(card); card.sourceElement.focus(); }
      }
    }, { signal });
    el.addEventListener('pointerdown', () => { el.setCssStyles({ zIndex: String(++this.z) }); }, { signal });
    if (mobile) this.enableMobile(card, header);
    else {
      this.enableNested(card);
      this.enableTextSelection(card);
      this.enableDrag(card, header);
    }
    const outlinePane = ref.kind === 'heading' && ref.headingFrom !== undefined
      ? element.closest('.reflo-outline-pane')?.getBoundingClientRect() : undefined;
    this.position(card, anchor, outlinePane);
    await this.render(card);
    if (reverse && this.cards.has(card)) await this.openMentions(card);
    if (this.cards.has(card) && !card.pinned) {
      this.position(card, anchor, outlinePane);
      if (focusPreview) card.el.focus({ preventScroll: true });
    }
  }

  private createContext(doc: Document): HTMLElement {
    const context = createDetachedEl(doc, 'div', { cls: 'reflo-preview-context markdown-rendered' });
    context.hidden = true;
    context.setAttribute('role', 'region');
    context.setAttribute('aria-label', t('原文上下文', 'Source context'));
    return context;
  }

  private enableHistory(card: Preview): void {
    const { el } = card;
    const signal = card.abort.signal;
    const activate = (event: MouseEvent | KeyboardEvent) => {
      if (!isDOMElement(event.target) || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      const label = event.target.closest('.reflo-preview-link');
      const ref = label && previewLink(label);
      if (!ref || !card.bodyReady || card.mentions || this.hasSelection(card)) return;
      event.preventDefault(); event.stopPropagation();
      // The note being read resolves its own local references. The editor
      // origin remains unchanged until an explicit jump to the source.
      const path = this.targetPath(ref, { path: card.path });
      if (path === card.path && ref.key === card.key && !card.hit) return;
      this.visit(card, { path, sourcePath: card.path, key: ref.key, heading: ref.kind === 'heading',
        noteName: ref.kind === 'heading' ? undefined : ref.noteName, title: displayName(ref),
        targetFrom: -1, contextOpen: this.host.settings.showContext });
    };
    el.addEventListener('click', event => {
      if (!event.button && event.detail <= 1) activate(event);
    }, { signal });
    el.addEventListener('keydown', event => {
      if (event.key === 'Enter' || event.key === ' ') activate(event);
    }, { signal });
  }

  private snapshot(card: Preview): Bookmark {
    if (card.restoring) return card.restoring;
    return {
      path: card.path, sourcePath: card.sourcePath, key: card.key, noteName: card.noteName,
      heading: card.heading, headingFrom: card.headingFrom, targetFrom: card.targetFrom,
      chosen: card.el.dataset.chosen === 'true', title: card.nameEl.textContent ?? '',
      hit: card.hit, contextOpen: card.contextOpen, top: card.body.scrollTop, left: card.body.scrollLeft,
      height: card.el.style.getPropertyValue('--reflo-reading-height'),
      width: card.el.style.getPropertyValue('--reflo-context-width'),
      maxHeight: card.el.style.maxHeight,
      reader: card.reader?.bookmark(), mentions: card.mentions
        ? { scope: card.mentions.currentScope, top: card.mentions.scrollTop } : undefined
    };
  }

  private travel(card: Preview, forward: boolean): void {
    const step = (forward ? card.future : card.past).pop();
    if (!step) return;
    const leaving = this.snapshot(card);
    (forward ? card.past : card.future).push(leaving);
    this.displayStep(card, step, leaving);
  }

  private visit(card: Preview, step: Bookmark): void {
    const leaving = this.snapshot(card);
    card.past.push(leaving);
    for (const frame of card.future) this.evict(frame);
    card.future.length = 0;
    this.displayStep(card, step, leaving);
  }

  // A bookmark is always available, even when its live view has been evicted.
  // Keep only a few recently visited views across *all* comparison windows.
  private readonly recent = new Map<Bookmark, SavedView>();

  private evict(step: Bookmark): void {
    const view = this.recent.get(step);
    if (!view) return;
    this.recent.delete(step);
    view.mentions?.destroy();
    view.reader?.destroy();
    view.component.unload();
  }

  invalidateHistory(path?: string): void {
    const affected = (entry: Location, list: boolean) => !path || entry.path === path ||
      entry.hit?.targetPath === path || (list && path.slice(0, path.lastIndexOf('/') + 1) ===
        entry.path.slice(0, entry.path.lastIndexOf('/') + 1));
    for (const [step, view] of this.recent) {
      if (affected(step, Boolean(view.mentions))) this.evict(step);
    }
    for (const card of this.cards) {
      if (affected(card, Boolean(card.mentions))) card.stale = true;
    }
  }

  private park(card: Preview, step: Bookmark): boolean {
    if (card.restoring || card.stale || !card.target || !card.bodyReady || card.pendingComponent ||
        card.deferredRefresh || card.contextOpen !== Boolean(card.reader)) return false;
    const panel = card.el.querySelector<HTMLElement>(':scope > .reflo-mentions-panel');
    if (card.mentions && (!panel || panel.getAttribute('aria-busy') === 'true')) return false;
    if (card.reader && !card.reader.park()) return false;
    const holder = createDetachedEl(card.el.ownerDocument, 'div');
    const saved: SavedView = {
      owner: card, holder, body: card.body, context: card.context, component: card.component,
      target: card.target, reader: card.reader, contextIndex: card.contextIndex,
      panel, mentions: card.mentions, location: card.locationEl.textContent ?? '',
      signature: card.contentSignature, top: card.context.scrollTop, left: card.context.scrollLeft
    };
    // In reading mode the target belongs to a page, even when it has scrolled
    // out of the seven-page window. Moving it separately would corrupt the page.
    if (!card.reader) holder.appendChild(card.body);
    holder.appendChild(card.context);
    if (panel) holder.appendChild(panel);
    this.recent.set(step, saved);
    const siblings = [...this.recent].filter(([, v]) => v.owner === card);
    if (siblings.length > (card.mobile ? 2 : 4)) this.evict(siblings[0][0]);
    if (this.recent.size > (card.mobile ? 3 : 8)) this.evict(this.recent.keys().next().value!);
    return true;
  }

  private restoreView(card: Preview, step: Bookmark, saved: SavedView): void {
    card.body = saved.body; card.context = saved.context; card.component = saved.component;
    card.reader = saved.reader; card.readerPath = saved.reader ? step.path : undefined;
    card.contextIndex = saved.contextIndex; card.contentSignature = saved.signature;
    card.bodyReady = true; card.target = saved.target; card.stale = false;
    card.locationEl.textContent = saved.location;
    card.jumpButton.disabled = false; card.contextButton.hidden = false;
    const footer = card.contextButton.parentElement!;
    footer.hidden = false;
    if (card.mentionsButton) card.mentionsButton.hidden = !!card.hit || card.heading;
    card.mentions = saved.mentions;
    this.setMentionsMode(card, Boolean(saved.mentions));
    card.el.classList.toggle('has-context', step.contextOpen);
    if (card.mobile) card.el.classList.toggle('is-formula', saved.target.math !== undefined);
    footer.before(...Array.from(saved.holder.children));
    card.layout?.position();
    if (card.reader) card.reader.resume(saved.top, saved.left);
    else {
      card.body.scrollTop = step.top ?? 0;
      card.body.scrollLeft = step.left ?? 0;
    }
    if (saved.panel) saved.panel.scrollTop = step.mentions?.top ?? 0;
  }

  private displayStep(card: Preview, step: Bookmark, leaving: Bookmark): void {
    this.clearChildren(card);
    if (!card.mobile && !card.pinned) card.el.focus({ preventScroll: true });
    // Take the destination out of the eviction queue before parking this view.
    const cached = this.recent.get(step);
    this.recent.delete(step);
    card.request++; card.revision++;
    if (!this.park(card, leaving)) {
      card.pendingComponent?.unload(); card.pendingComponent = undefined;
      this.closeMentions(card);
      card.reader?.destroy();
      card.component.unload();
      card.body.remove(); card.context.remove();
    }
    card.reader = undefined; card.readerPath = undefined; card.mentions = undefined;
    card.bodyReady = false; card.target = undefined; card.contextIndex = undefined;
    card.contentSignature = ''; card.deferredRefresh = false; card.restoring = undefined;
    card.path = step.path; card.sourcePath = step.sourcePath; card.key = step.key;
    card.heading = step.heading; card.noteName = step.noteName; card.headingFrom = step.headingFrom;
    card.targetFrom = step.targetFrom; card.hit = step.hit;
    card.contextOpen = step.contextOpen; card.updateContextButton();
    card.nameEl.textContent = step.title;
    if (step.chosen) card.el.dataset.chosen = 'true';
    else delete card.el.dataset.chosen;
    card.back.parentElement!.hidden = false;
    card.back.disabled = !card.past.length; card.forward.disabled = !card.future.length;
    this.cancelClose();
    if (step.height) card.el.setCssProps({ '--reflo-reading-height': step.height });
    if (step.width) card.el.setCssProps({ '--reflo-context-width': step.width });
    if (!card.mobile && step.maxHeight) card.el.setCssStyles({ maxHeight: step.maxHeight });
    if (cached) {
      this.restoreView(card, step, cached);
      return;
    }
    this.setMentionsMode(card, false);
    card.jumpButton.disabled = true; card.contextButton.hidden = true;
    if (card.mentionsButton) card.mentionsButton.hidden = true;
    card.body = createDetachedEl(card.el.ownerDocument, 'div', { cls: 'reflo-preview-body markdown-rendered' });
    card.context = this.createContext(card.el.ownerDocument);
    card.contextButton.parentElement!.before(card.body, card.context);
    card.component = new PreviewRenderComponent();
    card.locationEl.textContent = step.path.replace(/\.md$/i, '');
    card.restoring = step;
    void this.render(card);
  }

  private async previewMention(card: Preview, hit: FormulaMention): Promise<boolean> {
    const mentions = card.mentions;
    const index = await this.host.getIndex(hit.path);
    if (!mentions || card.mentions !== mentions || !index || !this.mentionLine(index, hit)) return false;
    this.visit(card, { path: hit.path, sourcePath: hit.path, hit: { ...hit }, heading: false,
      title: t('引用原句', 'Citing passage'), key: hit.key, targetFrom: -1, contextOpen: true });
    return true;
  }

  private mentionLine(index: DocumentIndex, hit: FormulaMention): Target | undefined {
    const { source } = index;
    const ref = index.references.find(r => r.from === hit.from && r.to === hit.to && !r.definition && r.key === hit.key);
    if (!ref || source.slice(ref.from, ref.to) !== hit.raw || numberedReferencePath(hit.path, ref.noteName) !== hit.targetPath) return;
    const from = source.lastIndexOf('\n', hit.from - 1) + 1;
    const end = source.indexOf('\n', hit.to);
    const to = end < 0 ? source.length : end;
    return { kind: 'addon', label: hit.label, from, to, focus: ref, key: hit.key,
      markdown: source.slice(from, to), line: source.slice(0, from).split('\n').length - 1,
      caption: '', heading: index.headings.findLast(h => h.from <= from)?.label ?? '' };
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
      if (!card.pinned && !el.contains(event.relatedTarget as Node | null)) this.scheduleClose();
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
      if (!card.pinned && !el.matches(':hover')) this.scheduleClose();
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
    if (card.layout) { card.layout.position(); return; }
    const win = card.el.ownerDocument.defaultView!;
    const rect = card.el.getBoundingClientRect();
    const width = Math.min(rect.width, win.innerWidth - 24);
    card.el.setCssStyles({ maxWidth: `${win.innerWidth - 24}px` });
    card.el.setCssStyles({ maxHeight: `${win.innerHeight - 32}px` });
    if (card.parent) {
      const parent = card.parent.el.getBoundingClientRect();
      const gap = 8;
      const right = win.innerWidth - parent.right - gap - 12;
      const left = parent.left - gap - 12;
      // Continue along the same side where possible. If the row is full,
      // start a staggered row above/below the link, keeping it accessible.
      const prior = card.parent.parent?.el.getBoundingClientRect();
      const preferLeft = prior && prior.left > parent.left;
      const side = !preferLeft && right >= width ? 1 : (!prior || preferLeft) && left >= width ? -1 : 0;
      let x: number, y: number;
      if (side) {
        x = side === 1 ? parent.right + gap : parent.left - width - gap;
        y = anchor.top - 52;
      } else {
        const below = win.innerHeight - anchor.bottom - gap - 12;
        const above = anchor.top - gap - 12;
        const under = below >= rect.height || below >= above;
        const height = Math.max(120, under ? below : above);
        card.el.setCssStyles({ maxHeight: `${height}px` });
        x = parent.left + (right > 34 ? 34 : -34);
        const clearBelow = parent.bottom + gap + rect.height <= win.innerHeight - 12 && parent.bottom - anchor.bottom < 100;
        const clearAbove = parent.top - gap - rect.height >= 12 && anchor.top - parent.top < 100;
        y = under ? (clearBelow ? parent.bottom : anchor.bottom) + gap
          : (clearAbove ? parent.top : anchor.top) - Math.min(rect.height, height) - gap;
      }
      card.el.setCssStyles({
        left: `${clamp(x, 12, win.innerWidth - width - 12)}px`,
        top: `${clamp(y, 12, win.innerHeight - card.el.offsetHeight - 12)}px`
      });
      return;
    }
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

  private enableMobile(card: Preview, header: HTMLElement): void {
    const win = card.el.ownerDocument.defaultView!, signal = card.abort.signal;
    card.el.querySelectorAll<HTMLButtonElement>('.reflo-history button, .reflo-preview-controls button, .reflo-preview-footer button')
      .forEach(button => bindTouchButton(button, signal));
    const layout = new MobilePreviewLayout(card.el, card.pinButton, card.pen, signal);
    card.layout = layout;
    if (card.pen) {
      this.enablePenDrag(card, header);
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
        if (!this.cards.has(card)) return;
        if (dy < 0 || layout.expanded) layout.setExpanded(dy < 0);
        else this.closeTransient();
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
        if (this.transient === card) this.transient = undefined;
        this.cancelOpen(); this.cancelClose();
      }
      card.el.classList.add('is-dragging');
      card.layout?.moveTo(gesture.left + dx, gesture.top + dy);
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
    card.pinButton.setAttribute('aria-label', card.pinned ? t('取消固定', 'Unpin') : t('固定此预览，留在旁边对照', 'Pin this preview for comparison'));
    setIcon(card.pinButton, card.pinned ? 'pin-off' : 'pin');
    if (card.pinned) {
      if (card.parent) {
        this.detach(card);
        card.sourceElement = card.el;
        this.scheduleClose();
      }
      if (this.transient === card) { this.transient = undefined; this.cancelClose(); }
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
    if (!card.mentions) card.stale = false;
    await this.renderFrame(card, request);
    if (request !== card.request || !this.cards.has(card) || !card.restoring) return;
    const step = card.restoring;
    card.restoring = undefined;
    if (!card.contextOpen) {
      card.body.scrollTop = step.top ?? 0; card.body.scrollLeft = step.left ?? 0;
    }
    if (step.mentions && card.target) await this.openMentions(card, step.mentions);
  }

  private async renderFrame(card: Preview, request: number): Promise<void> {
    let index: DocumentIndex | undefined, unavailable = false;
    try { index = await this.host.getIndex(card.path); }
    catch { unavailable = true; }
    if (!this.cards.has(card) || request !== card.request) return;
    const mention = card.hit && index && this.mentionLine(index, card.hit);
    const targets = card.hit ? (mention ? [mention] : []) : this.host.navigationTargets(index, card.key, card.headingFrom);
    const candidates = targets.map(target => ({ path: card.path, target }));
    const chosen = candidates.length === 1 ? candidates[0]
      : card.el.dataset.chosen === 'true' ? candidates.find(c => c.path === card.path && c.target.from === card.targetFrom) : undefined;
    if (card.mentionsButton) card.mentionsButton.hidden = !chosen || !!card.hit || card.heading;
    if (card.mentions && (!chosen || chosen.path !== card.path || chosen.target.from !== card.targetFrom)) this.closeMentions(card);
    if (chosen) card.mentions?.updateTargetFrom(chosen.target.from);
    const contextIndex = chosen && card.contextOpen ? index : undefined;
    // In the reader the heading is the anchor. Its section body belongs to the
    // following pages, including subsections and the next chapter.
    const markdown = (target: NavigationTarget) => target.kind === 'heading' && contextIndex
      ? contextIndex.source.slice(target.focus.from, target.focus.to) : target.markdown;
    // Source positions change while typing above a target; its visible content
    // does not. Only the ambiguous chooser needs positions in its signature.
    const signature = JSON.stringify([chosen?.path ?? card.path, unavailable,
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
      this.clearChildren(card);
      card.contentSignature = '';
      card.bodyReady = false;
      card.component.unload(); card.component = component;
      if (body === card.body) body.empty();
      else { card.body.replaceWith(body); card.body = body; }
      card.context.empty(); card.context.hidden = true;
    }
    card.contextButton.hidden = !chosen;
    if (card.mobile) card.el.classList.toggle('is-formula', chosen?.target.math !== undefined);
    if (!card.mobile) card.contextButton.parentElement!.hidden = !chosen;
    card.target = undefined;
    card.jumpButton.disabled = true;
    if (!candidates.length) {
      card.locationEl.textContent = card.heading || card.hit ? card.path.replace(/\.md$/, '') : card.noteName ?? t('本篇笔记', 'This note');
      if (unavailable) {
        body.createEl('p', { text: t('暂时无法读取目标笔记，请重试。', 'Could not read the target note. Please try again.'), cls: 'reflo-muted' });
        card.contentSignature = signature; card.pendingComponent = undefined;
        return;
      }
      body.createDiv({ cls: 'reflo-empty-icon', text: '∅' });
      body.createEl('strong', { text: card.hit ? t('引用位置已变化', 'The citation moved') : card.heading ? t('未找到这个章节', 'Section not found') : t('未找到这个编号', 'Number not found') });
      const hint = card.noteName ? t(`请检查同文件夹内的笔记「${card.noteName}」及其中的编号。`, `Check the number in “${card.noteName}” in the same folder.`) : t('请检查当前笔记中的编号和目标标记。', 'Check the label and target marker in this note.');
      body.createEl('p', { text: card.hit ? t('请返回引用处并刷新。', 'Go back and refresh the citations.') : card.heading ? t('检查笔记路径和章节标题是否正确，或目标是否已被删除。', 'Check the note path and heading. The section may have been deleted.') : hint, cls: 'reflo-muted' });
      card.contentSignature = signature; card.pendingComponent = undefined;
      return;
    }
    if (!chosen) {
      card.locationEl.textContent = t(`${candidates.length} 个同名编号`, `${candidates.length} matching targets`);
      body.createEl('p', { text: t('找到多个同号目标，请选择本次要查看的位置。', 'Choose a target to preview.'), cls: 'reflo-muted' });
      for (const { path, target: option } of candidates) {
        const button = body.createEl('button', { cls: 'reflo-candidate' });
        const note = path === card.origin.path ? '' : `${path.replace(/\.md$/, '')} · `;
        button.createEl('strong', { text: `${note}${option.heading} · ${t(`第 ${option.line + 1} 行`, `Line ${option.line + 1}`)}` });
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
    card.nameEl.textContent = card.hit ? t('引用原句', 'Citing passage') : displayName(target);
    const location = `${card.path !== card.origin.path ? card.path.split('/').at(-1)!.replace(/\.md$/, '') + ' · ' : ''}${target.heading}`;
    card.locationEl.textContent = card.heading ? card.path.replace(/\.md$/, '') : `${location}${(target.tagCount ?? 0) > 1 ? t(' · 完整公式组', ' · Full group') : ''}`;
    try {
      if (target.math !== undefined) {
        const focused = contextIndex ? undefined : focusMath(target.math, target.label);
        if (focused) card.locationEl.textContent = location + t(' · 公式节选', ' · Excerpt');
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
          card.locationEl.textContent = location + t(' · 完整公式组', ' · Full group');
          await finishRenderMath();
          if (!current()) { discard(); return; }
        }
        body.scrollTop = 0; body.scrollLeft = 0;
        if ((target.tagCount ?? 0) > 1) highlightMathRow(body, target as Target);
      } else {
        const bodyMarkdown = markdown(target);
        await renderPreviewMarkdown(this.host.app, bodyMarkdown, body, card.path, component,
          { index, headingLinks: this.host.settings.headingLinks, span: { from: target.from, to: target.from + bodyMarkdown.length } });
        if (!current()) { discard(); return; }
        const contentTarget = !!card.hit || target.kind === 'heading' || target.kind === 'definition' || target.kind === 'theorem';
        if (!contentTarget || target.caption) {
          const caption = body.createDiv({ cls: 'reflo-object-caption' });
          if (!contentTarget) {
            const label = caption.createEl('strong', { text: displayName(target) });
            if (target.definition && index) bindPreviewSource(label, index.source.slice(target.definition.from, target.definition.to), 'reference');
          }
          if (target.caption) {
            const description = caption.createDiv();
            await renderPreviewMarkdown(this.host.app, target.caption, description, card.path, component, { headingLinks: this.host.settings.headingLinks });
          }
        }
      }
    } catch (error) {
      console.error('Reference Buoys: preview rendering failed', error);
      if (current()) {
        body.empty();
        body.createEl('p', { text: t('这个内容暂时无法渲染，仍可跳到原文查看。', 'Unable to render this content. You can still jump to the source.'), cls: 'reflo-muted' });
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
    const reader = new ContextReader(this.host.app, card.context, card.body, index, anchor, card.path, this.host.settings.headingLinks);
    card.reader = reader; card.readerPath = card.path;
    try { await reader.open(card.restoring?.reader); }
    catch (error) {
      if (card.reader !== reader) return;
      console.error('Reference Buoys: context rendering failed', error);
      reader.destroy(); card.reader = undefined;
      card.context.hidden = false;
      card.context.createEl('p', { text: t('上下文暂时无法渲染，请收起后重试。', 'Could not render the context. Collapse and retry.'), cls: 'reflo-muted' });
    }
  }

  private setContextSize(card: Preview, open: boolean): void {
    if (card.el.classList.contains('has-context') === open) return;
    if (open && card.restoring?.height && card.restoring.contextOpen) {
      card.el.classList.add('has-context');
      card.layout?.position();
      return;
    }
    const win = card.el.ownerDocument.defaultView!;
    const rect = card.el.getBoundingClientRect();
    if (open) {
      const height = Math.max(rect.height, Math.min(560, Math.max(330, rect.height + 160)));
      card.el.setCssProps({ '--reflo-reading-height': `${height}px` });
      if (card.mobile) {
        // Keep a long formula's width when the original text is added around it.
        const fit = card.el.classList.contains('is-formula') && !card.layout?.expanded;
        card.el.setCssProps({ '--reflo-context-width': `${fit ? rect.width : 0}px` });
      } else {
        card.el.setCssStyles({ maxHeight: `${win.innerHeight - 24}px` });
        card.el.setCssStyles({ top: `${clamp(rect.top, 12, Math.max(12, win.innerHeight - height - 12))}px` });
      }
    } else if (!card.mobile) {
      // A long section can fill the available space as soon as it is restored.
      card.el.setCssStyles({ maxHeight: `${Math.max(120, win.innerHeight - rect.top - 12)}px` });
    }
    card.el.classList.toggle('has-context', open);
    card.layout?.position();
  }

  private targetPath(ref: PreviewReference, origin: Pick<ReferenceOrigin, 'path'>): string {
    if (ref.kind !== 'heading') return numberedReferencePath(origin.path, ref.noteName) ?? '';
    // Outline positions refer to an already resolved vault file. Looking that
    // path up as a wikilink again could select another note with the same name.
    if (ref.headingFrom !== undefined) return ref.linkpath || origin.path;
    return this.host.headingPath(ref.linkpath, origin.path) ?? '';
  }

  private async openMentions(card: Preview, restore?: Bookmark['mentions']): Promise<void> {
    const target = card.target;
    if (!target || target.kind === 'heading' || card.hit || !card.mentionsButton || card.mentions) return;
    const panel = createDetachedEl(card.el.ownerDocument, 'div');
    panel.className = 'reflo-mentions-panel';
    card.mentionsButton.parentElement!.before(panel);
    this.clearChildren(card);
    this.setMentionsMode(card, true);
    const mentions = new FormulaMentions(panel, {
      getIndex: path => this.host.getIndex(path, false),
      siblingMarkdownPaths: path => this.host.siblingMarkdownPaths(path),
      previewMention: hit => this.previewMention(card, hit),
      followMention: async hit => {
        const success = await this.host.jump({ kind: 'mention', mention: hit }, this.host.originForPreview(card.origin), hit.path);
        if (success && !card.pinned) this.closeBranch(card);
        return success;
      }
    }, { path: card.path, key: target.key, label: target.label, from: target.from },
    { sourcePath: card.sourcePath });
    card.mentions = mentions;
    await mentions.open(restore?.scope, restore?.top);
    if (!this.cards.has(card) || card.mentions !== mentions) return;
    if (card.layout) card.layout.position();
    else if (card.pinned) this.fitPinned(card);
    else if (!card.past.length && !card.future.length) {
      this.position(card, card.sourceElement.getBoundingClientRect());
      const remaining = card.el.ownerDocument.defaultView!.innerHeight - card.el.getBoundingClientRect().top - 12;
      card.el.setCssStyles({ maxHeight: `${Math.max(120, remaining)}px` });
    }
  }

  private closeMentions(card: Preview): void {
    if (!card.mentions) return;
    card.mentions.destroy(); card.mentions = undefined;
    card.el.querySelector(':scope > .reflo-mentions-panel')?.remove();
    this.setMentionsMode(card, false);
  }
  private setMentionsMode(card: Preview, active: boolean): void {
    card.el.classList.toggle('has-mentions', active);
    if (!card.mentionsButton) return;
    card.mentionsButton.textContent = active ? t('返回预览', 'Back to preview') : t('引用处', 'Citations');
    card.mentionsButton.setAttribute('aria-expanded', String(active));
  }
  private sameSource(card: Preview, ref: PreviewReference, origin: ReferenceOrigin): boolean {
    if (card.hit || card.past.length || card.origin.path !== origin.path) return false;
    return ref.kind === 'heading' ? card.path === this.targetPath(ref, origin) && card.headingFrom === ref.headingFrom
      : card.origin.path === origin.path && card.noteName === ref.noteName;
  }
  mapPositions(path: string, changes: ChangeDesc, source?: string): void {
    this.invalidateHistory(path);
    for (const card of this.cards) {
      if (card.origin.path === path) {
        card.origin.from = changes.mapPos(card.origin.from, 1);
        card.origin.to = changes.mapPos(card.origin.to, -1);
      }
      if (card.path === path) card.reader?.mapPositions(changes, source);
      const update = (step: Location) => {
        if (step.hit?.targetPath === path && step.hit.targetFrom <= changes.length) {
          step.hit.targetFrom = changes.mapPos(step.hit.targetFrom, 1);
        }
        if (step.path !== path) return;
        if (step.targetFrom >= 0) step.targetFrom = step.targetFrom <= changes.length ? changes.mapPos(step.targetFrom, 1) : -1;
        if (step.headingFrom !== undefined && step.headingFrom >= 0) {
          step.headingFrom = step.headingFrom <= changes.length ? changes.mapPos(step.headingFrom, 1, MapMode.TrackAfter) ?? -1 : -1;
        }
        if (step.hit && step.hit.to <= changes.length) {
          step.hit.from = changes.mapPos(step.hit.from, 1);
          step.hit.to = changes.mapPos(step.hit.to, -1);
        }
      };
      update(card);
      for (const frame of [...card.past, ...card.future]) {
        update(frame);
        const span = frame.reader?.span;
        if (!span || frame.path !== path) continue;
        if (span.to > changes.length) frame.reader = undefined;
        else {
          span.from = changes.mapPos(span.from, 1);
          span.to = changes.mapPos(span.to, -1);
        }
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
      if (card.mobile) {
        if (!card.pinned && card.origin.path !== path) this.close(card);
      } else {
        card.el.hidden = card.origin.path !== path && card.path !== path;
      }
    }
  }
  rename(from: string, to: string): void {
    this.invalidateHistory();
    for (const card of this.cards) {
      if (card.origin.path === from) card.origin.path = to;
      const retarget = (frame: Location) => {
        if (frame.sourcePath === from) frame.sourcePath = to;
        if (frame.hit?.path === from) frame.hit.path = to;
        if (frame.hit?.targetPath === from) frame.hit.targetPath = to;
        const destination = frame.heading ? (frame.path === from ? to : frame.path)
          : numberedReferencePath(frame.sourcePath, frame.noteName) ?? '';
        const changed = frame.path !== destination || frame.path === from;
        frame.path = destination;
        return changed;
      };
      for (const frame of [...card.past, ...card.future]) retarget(frame);
      if (retarget(card)) {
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
  private closeBranch(card: Preview): void {
    while (card.parent && !card.parent.pinned) card = card.parent;
    this.close(card);
  }
  private close(card: Preview): void {
    if (!this.cards.delete(card)) return;
    this.clearChildren(card);
    this.detach(card);
    for (const [step, view] of this.recent) if (view.owner === card) this.evict(step);
    if (this.selecting === card) this.selecting = undefined;
    this.closeMentions(card);
    card.reader?.destroy(); card.reader = undefined;
    card.revision++; card.abort.abort(); card.pendingComponent?.unload(); card.component.unload(); card.el.remove();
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
