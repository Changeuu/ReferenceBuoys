import { editorLivePreviewField, type MarkdownView, type MarkdownPostProcessorContext } from 'obsidian';
import { indexField } from './editor';
import type { DocumentIndex } from './core/model';
import { parseHeadingLink, type HeadingReference } from './core/headings';
import type { ReferenceOrigin } from './ui/previews';
import type ReferenceBuoysPlugin from './main';
import { isDOMElement, isDOMNode } from './ui/document-dom';

interface Link { el: HTMLElement; ref: HeadingReference; origin: ReferenceOrigin }

/** Intercept native link events at the pane boundary, without replacing Obsidian's link DOM. */
export class HeadingLinks {
  private panes = new Map<MarkdownView, AbortController>();
  private reading = new WeakMap<HTMLElement, Link>();
  constructor(private host: ReferenceBuoysPlugin) {}

  refresh(views: Set<MarkdownView>): void {
    for (const [view, abort] of this.panes) if (!views.has(view)) { abort.abort(); this.panes.delete(view); }
    for (const view of views) if (!this.panes.has(view)) {
      const abort = new AbortController(); this.panes.set(view, abort);
      const options = { capture: true, signal: abort.signal };
      const resolve = (event: Event): Link | undefined => this.resolve(view, event);
      for (const type of ['pointerdown', 'mousedown']) view.contentEl.addEventListener(type, event => {
        const mouse = event as MouseEvent;
        if (mouse.button !== 0 || modified(mouse) || !resolve(event)) return;
        // Avoid moving the caret into the source token or triggering native navigation before click.
        event.stopPropagation();
        if (this.host.isMobile && this.host.settings.penReadingMode) event.stopImmediatePropagation();
        // A completed touch tap emits a compatibility mousedown that can focus
        // the editor and move its caret. Cancel only that mouse default; leave
        // touch pointerdown untouched so a swipe can still scroll the note.
        if (type === 'mousedown' || !this.host.isMobile || (this.host.settings.penReadingMode
          && (event as PointerEvent).pointerType !== 'touch')) event.preventDefault();
      }, options);
      view.contentEl.addEventListener('click', event => {
        if (event.button !== 0 || modified(event)) return;
        const link = resolve(event); if (!link) return;
        event.preventDefault(); event.stopPropagation();
        if (this.host.isMobile && this.host.settings.penReadingMode) event.stopImmediatePropagation();
        this.host.activateReference(link.el, link.ref, link.origin, event);
      }, options);
      view.contentEl.addEventListener('mouseover', event => {
        if (this.host.isMobile) {
          if (this.host.settings.penReadingMode && resolve(event)) event.stopPropagation();
          return;
        }
        if (modified(event)) return;
        const link = resolve(event); if (!link) return;
        // Core Page Preview listens for the same native link hover; one preview is enough.
        event.stopPropagation();
        if (isDOMNode(event.relatedTarget) && link.el.contains(event.relatedTarget)) return;
        this.host.previews.queue(link.el, link.ref, link.origin);
      }, options);
      view.contentEl.addEventListener('pointerover', event => {
        if (this.host.isMobile && this.host.settings.penReadingMode && !modified(event) && resolve(event)) event.stopPropagation();
      }, options);
      view.contentEl.addEventListener('mouseout', event => {
        if (this.host.isMobile) return;
        const link = resolve(event); if (!link) return;
        if (isDOMNode(event.relatedTarget) && link.el.contains(event.relatedTarget)) return;
        this.host.previews.leaveSource(event.relatedTarget);
      }, options);
      view.contentEl.addEventListener('focusin', event => {
        const link = resolve(event);
        if (link && !this.host.isMobile) this.host.previews.queue(link.el, link.ref, link.origin);
      }, options);
      view.contentEl.addEventListener('focusout', event => {
        if (this.host.isMobile) return;
        if (resolve(event)) this.host.previews.leaveSource(event.relatedTarget);
      }, options);
      view.contentEl.addEventListener('keydown', event => {
        if (event.key !== 'Enter' || modified(event)) return;
        const link = resolve(event); if (!link) return;
        event.preventDefault(); event.stopPropagation();
        this.host.activateReference(link.el, link.ref, link.origin);
      }, options);
    }
  }

  bindReading(el: HTMLElement, ctx: MarkdownPostProcessorContext, index: DocumentIndex): void {
    const section = ctx.getSectionInfo(el);
    let from = section ? index.source.split('\n').slice(0, section.lineStart).reduce((n, line) => n + line.length + 1, 0) : 0;
    const links = [...el.querySelectorAll<HTMLElement>('a.internal-link')];
    if (el.matches('a.internal-link')) links.unshift(el);
    for (const anchor of links) {
      if (anchor.closest('.internal-embed')) continue;
      const href = anchor.getAttribute('data-href') ?? anchor.getAttribute('href');
      if (!href) continue;
      // Reading view can expand a short wikilink to a vault-relative path,
      // append .md, or URI-encode its href. Match the destination, not spelling.
      const variants = [href];
      try { const decoded = decodeURIComponent(href); if (decoded !== href) variants.push(decoded); } catch { /* Literal percent signs are valid filenames. */ }
      const parsed = variants.map(value => parseHeadingLink(`[[${value}]]`)).filter(r => r !== undefined);
      const ref = index.headingLinks.find(r => r.from >= from && parsed.some(candidate => {
        if (r.key !== candidate.key) return false;
        if (r.linkpath === candidate.linkpath) return true;
        const path = this.host.headingPath(r.linkpath, ctx.sourcePath);
        return path !== undefined && path === this.host.headingPath(candidate.linkpath, ctx.sourcePath);
      }));
      if (!ref) continue;
      from = ref.to;
      this.reading.set(anchor, { el: anchor, ref, origin: { path: ctx.sourcePath, from: ref.from, to: ref.to } });
    }
  }

  private resolve(view: MarkdownView, event: Event): Link | undefined {
    if (!this.host.settings.headingLinks || !isDOMElement(event.target)) return;
    const element = event.target as HTMLElement;
    if (element.closest('.internal-embed, .reflo-preview')) return;
    if (element.closest('.cm-editor')) {
      const cm = this.host.cmForView(view), path = view.file?.path;
      if (!cm || !path || !cm.state.field(editorLivePreviewField, false)) return;
      // Native Live Preview splits note names, heading fragments and aliases
      // into different spans. Resolve their source position instead of relying
      // on the filename span's CSS class being present on every part.
      const el = element.closest<HTMLElement>('a.internal-link, .cm-hmd-internal-link, .cm-link-alias, .cm-underline') ?? element;
      if (!cm.contentDOM.contains(el) || el === el.closest('.cm-line') || el === cm.contentDOM) return;
      let position: number;
      try { position = cm.posAtDOM(el); } catch { return; }
      const ref = cm.state.field(indexField).headingLinks.find(r => position >= r.from && position < r.to);
      if (!ref || cm.state.selection.ranges.some(s => s.empty ? s.head > ref.from && s.head <= ref.to : s.from < ref.to && s.to > ref.from)) return;
      return { el, ref, origin: { path, from: ref.from, to: ref.to, cm } };
    }
    const el = element.closest<HTMLElement>('a.internal-link');
    if (!el) return;
    const link = this.reading.get(el);
    return link && link.origin.path === view.file?.path ? { ...link, origin: { ...link.origin, view } } : undefined;
  }

  destroy(): void { for (const abort of this.panes.values()) abort.abort(); this.panes.clear(); }
}

function modified(event: MouseEvent | KeyboardEvent): boolean { return event.ctrlKey || event.metaKey || event.altKey || event.shiftKey; }
