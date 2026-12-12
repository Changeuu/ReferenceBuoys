import { t } from '../i18n';
import { MarkdownView } from 'obsidian';
import type { HeadingTarget, PreviewReference } from '../core/headings';
import type { DocumentIndex } from '../core/model';
import type ReferenceBuoysPlugin from '../main';
import type { ReferenceOrigin } from './previews';
import { bindOutlineKeys } from './outline-keys';
import { createDetachedEl } from './document-dom';

interface OutlineView {
  containerEl?: HTMLElement;
  contentEl?: HTMLElement;
  getViewType?: () => string;
  file?: unknown;
  getState?: () => { file?: unknown };
  getOwner?: () => unknown;
  findCorrespondingLeaf?: () => { view?: unknown } | null;
  cachedHeadingDom?: unknown;
}
interface NativeItem {
  selfEl?: HTMLElement;
  innerEl?: HTMLElement;
  heading?: { heading?: string; level?: number; position?: { start?: { offset?: number; line?: number } } };
  parent?: unknown;
}
interface Binding {
  pane: Pane;
  row: HTMLElement;
  button: HTMLButtonElement;
  abort: AbortController;
  path: string;
  heading: HeadingTarget;
}
interface Pane {
  view: OutlineView;
  root: HTMLElement;
  abort: AbortController;
  observer?: MutationObserver;
  frame?: number;
  generation: number;
  hints: string;
  pointer?: { x: number; y: number };
  hoverBlocked: boolean;
  bindings: Map<HTMLElement, Binding>;
}
interface Row { el: HTMLElement; label: string; path: string[]; level?: number; native?: NativeItem }

/** Small preview sources beside the core Outline's original, untouched rows.
 * Obsidian 1.15.1 keeps cachedHeadingDom (selfEl + heading.position) even when
 * its tree virtualizes offscreen rows. Every private capability is optional;
 * older versions fall back to unambiguous DOM paths and document order. */
export class OutlinePreviews {
  private panes = new Map<OutlineView, Pane>();
  private active?: Binding;
  private activeMode?: 'hover' | 'click' | 'keyboard';
  private activation = 0;
  private disposed = false;
  constructor(private host: ReferenceBuoysPlugin) {}

  refresh(): void {
    if (this.disposed) return;
    const views = new Set<OutlineView>();
    if (!this.host.isMobile && this.host.settings.headingLinks) {
      for (const leaf of this.host.app.workspace.getLeavesOfType('outline')) {
        const view = leaf.view as unknown as OutlineView;
        if (isOutline(view)) views.add(view);
      }
    }
    for (const [view, pane] of this.panes) if (!views.has(view)) this.detach(pane);
    for (const view of views) {
      const root = isElement(view.contentEl) ? view.contentEl : isElement(view.containerEl) ? view.containerEl : undefined;
      if (!root) continue;
      let pane = this.panes.get(view);
      if (pane && pane.root !== root) { this.detach(pane); pane = undefined; }
      const hints = this.fileHints(view).join('\u0000');
      if (!pane) {
        pane = this.attach(view, root, hints);
        this.schedule(pane);
      } else if (hints !== pane.hints) {
        pane.hints = hints;
        this.invalidate(pane);
        this.schedule(pane);
      }
    }
  }

  destroy(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const pane of [...this.panes.values()]) this.detach(pane);
  }

  private attach(view: OutlineView, root: HTMLElement, hints: string): Pane {
    const pane: Pane = { view, root, hints, abort: new AbortController(), generation: 0, hoverBlocked: false, bindings: new Map() };
    this.panes.set(view, pane);
    root.classList.add('reflo-outline-pane');
    const Observer = root.ownerDocument.defaultView?.MutationObserver;
    if (Observer) {
      pane.observer = new Observer(records => {
        if (!records.some(record => externalMutation(record, pane))) return;
        this.invalidate(pane);
        this.schedule(pane);
      });
      pane.observer.observe(root, { childList: true, characterData: true, subtree: true, attributes: true,
        attributeFilter: ['data-heading', 'data-line', 'data-offset', 'data-level', 'data-path', 'data-file', 'aria-level'] });
    }
    root.addEventListener('scroll', () => {
      // Scrolling cancels hover, not a valid in-flight DOM reconciliation.
      // A new row appearing under a stationary pointer is not a new hover.
      pane.hoverBlocked = true;
      if (this.activeMode === 'hover') this.cancel(pane);
    }, { capture: true, passive: true, signal: pane.abort.signal });
    root.ownerDocument.addEventListener('pointermove', event => this.trackPointer(pane, event, true),
      { capture: true, passive: true, signal: pane.abort.signal });
    root.ownerDocument.defaultView?.addEventListener('blur', () => this.cancel(pane), { signal: pane.abort.signal });
    return pane;
  }

  private invalidate(pane: Pane): void {
    pane.generation++;
    this.cancel(pane);
  }
  private cancel(pane: Pane): void {
    if (this.active?.pane !== pane) return;
    this.activation++;
    this.active = undefined;
    this.host.previews.leaveSource();
  }
  private schedule(pane: Pane): void {
    if (pane.frame !== undefined || this.disposed || this.panes.get(pane.view) !== pane) return;
    const win = pane.root.ownerDocument.defaultView;
    if (!win) return;
    pane.frame = win.requestAnimationFrame(() => {
      pane.frame = undefined;
      void this.reconcile(pane);
    });
  }
  private detach(pane: Pane): void {
    this.invalidate(pane);
    pane.abort.abort(); pane.observer?.disconnect();
    if (pane.frame !== undefined) pane.root.ownerDocument.defaultView?.cancelAnimationFrame(pane.frame);
    for (const binding of pane.bindings.values()) this.remove(binding);
    pane.bindings.clear(); pane.root.classList.remove('reflo-outline-pane');
    this.panes.delete(pane.view);
  }
  private remove(binding: Binding): void {
    if (this.active === binding) this.cancel(binding.pane);
    binding.abort.abort(); binding.button.remove();
  }

  private fileHints(view: OutlineView): string[] {
    const explicit = filePath(view.file) ?? filePath(safely(() => view.getState?.().file));
    if (explicit) return [explicit];
    const owner = this.owner(view);
    const ownerPath = filePath((owner as { file?: unknown } | undefined)?.file);
    if (ownerPath) return [ownerPath];
    const workspace = this.host.app.workspace;
    const active = workspace.getActiveViewOfType(MarkdownView);
    return [...new Set([
      filePath(active?.file), filePath(workspace.getActiveFile()),
      ...workspace.getLeavesOfType('markdown').map(leaf => filePath((leaf.view as MarkdownView).file))
    ].filter((path): path is string => Boolean(path)))];
  }

  private owner(view: OutlineView): unknown {
    return safely(() => view.getOwner?.()) ?? safely(() => view.findCorrespondingLeaf?.()?.view);
  }

  private async reconcile(pane: Pane): Promise<void> {
    const generation = pane.generation;
    const rows = outlineRows(pane);
    if (!rows.length) {
      this.apply(pane, undefined, new Map());
      return;
    }
    const hints = this.fileHints(pane.view);
    const results = await Promise.all(hints.map(async path => {
      const file = this.host.app.vault.getAbstractFileByPath(path);
      let index: DocumentIndex | undefined;
      try { index = file && /\.md$/i.test(path) ? await this.host.getIndex(path) : undefined; }
      catch { /* An unavailable/deleted note has no safe preview source. */ }
      if (this.host.app.vault.getAbstractFileByPath(path) !== file) index = undefined;
      return { path, index, matches: index ? matchRows(rows, index, pane.view) : new Map<HTMLElement, HeadingTarget>() };
    }));
    if (this.disposed || this.panes.get(pane.view) !== pane || generation !== pane.generation) return;
    const currentHints = this.fileHints(pane.view).join('\u0000');
    if (currentHints !== hints.join('\u0000') || !isOutline(pane.view)) {
      pane.hints = currentHints; this.invalidate(pane);
      if (isOutline(pane.view)) this.schedule(pane); else this.detach(pane);
      return;
    }
    const explicit = filePath(pane.view.file) ?? filePath(safely(() => pane.view.getState?.().file))
      ?? filePath((this.owner(pane.view) as { file?: unknown } | undefined)?.file);
    const usable = explicit ? results.filter(result => result.path === explicit)
      : results.filter(result => rows.length && result.matches.size === rows.length);
    // An unbound/sidebar view with two identical open-note outlines is ambiguous.
    const chosen = usable.length === 1 ? usable[0] : undefined;
    pane.hints = hints.join('\u0000');
    this.apply(pane, chosen?.path, chosen?.matches ?? new Map<HTMLElement, HeadingTarget>());
  }

  private apply(pane: Pane, path: string | undefined, matches: Map<HTMLElement, HeadingTarget>): void {
    for (const [row, binding] of pane.bindings) {
      const heading = matches.get(row);
      if (!path || !heading || !pane.root.contains(row)) {
        this.remove(binding); pane.bindings.delete(row);
      } else {
        if (binding.path !== path || binding.heading.from !== heading.from || binding.heading.label !== heading.label) {
          if (this.active === binding) this.cancel(pane);
          binding.path = path; binding.heading = heading;
        }
        binding.button.setAttribute('aria-label', `${t('预览章节：', 'Preview section: ')}${rowLabel(row)}`);
        // Native search/rerender may clear a row without replacing its selfEl.
        if (binding.button.parentElement !== row) row.appendChild(binding.button);
      }
    }
    if (!path) return;
    for (const [row, heading] of matches) if (!pane.bindings.has(row) && pane.root.contains(row)) {
      const button = createDetachedEl(row.ownerDocument, 'button');
      button.type = 'button'; button.className = 'reflo-outline-trigger'; button.textContent = '•'; button.draggable = false;
      button.setAttribute('aria-label', `${t('预览章节：', 'Preview section: ')}${rowLabel(row)}`);
      const binding: Binding = { pane, row, button, path, heading, abort: new AbortController() };
      pane.bindings.set(row, binding);
      this.listen(binding);
      row.appendChild(button);
    }
  }

  private listen(binding: Binding): void {
    const { button, row, abort } = binding, options = { signal: abort.signal };
    bindOutlineKeys(this.host.app, button, abort.signal, () => void this.activate(binding, 'keyboard'));
    button.addEventListener('pointerover', event => {
      event.stopPropagation();
      if (isNode(event.relatedTarget) && button.contains(event.relatedTarget)) return;
      if (!this.hoverAllowed(binding.pane, event)) return;
      void this.activate(binding, 'hover');
    }, options);
    button.addEventListener('pointermove', event => {
      if (this.active !== binding && this.hoverAllowed(binding.pane, event)) void this.activate(binding, 'hover');
    }, options);
    button.addEventListener('mouseover', event => event.stopPropagation(), options);
    button.addEventListener('pointerleave', event => {
      if (this.active !== binding) return;
      this.activation++;
      const sameRow = isNode(event.relatedTarget) && row.contains(event.relatedTarget);
      if (!sameRow) this.active = undefined;
      this.host.previews.leaveSource(event.relatedTarget, sameRow ? row : undefined);
    }, options);
    row.addEventListener('pointerleave', event => {
      if (this.active !== binding) return;
      this.activation++;
      this.active = undefined;
      this.host.previews.leaveSource(event.relatedTarget);
    }, options);
    for (const type of ['pointerdown', 'mousedown'] as const) button.addEventListener(type, event => {
      event.stopPropagation();
      if (event.button === 0) { event.preventDefault(); button.focus({ preventScroll: true }); }
    }, options);
    button.addEventListener('click', event => {
      event.preventDefault(); event.stopPropagation();
      if (event.button === 0) void this.activate(binding, 'click');
    }, options);
    button.addEventListener('auxclick', event => { event.preventDefault(); event.stopPropagation(); }, options);
    button.addEventListener('dragstart', event => { event.preventDefault(); event.stopPropagation(); }, options);
    button.addEventListener('keydown', event => {
      if (event.defaultPrevented) return;
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault(); event.stopPropagation();
        if (!event.repeat) void this.activate(binding, 'keyboard');
      } else if (event.key === 'Escape' && this.active === binding) {
        event.preventDefault(); event.stopPropagation();
        this.activation++;
        this.active = undefined; this.host.previews.closeTransient();
      }
    }, options);
    button.addEventListener('blur', event => {
      if (this.active !== binding) return;
      if (isElement(event.relatedTarget) && event.relatedTarget.closest('.reflo-preview')) return;
      this.activation++;
      this.active = undefined; this.host.previews.leaveSource(event.relatedTarget);
    }, options);
  }

  private async activate(binding: Binding, mode: 'hover' | 'click' | 'keyboard'): Promise<void> {
    const pane = binding.pane, generation = pane.generation;
    if (!this.valid(binding)) return;
    const activation = ++this.activation;
    this.active = binding; this.activeMode = mode;
    // Paragraph edits can move headings without changing Outline's row text.
    // Resolve again on a real interaction instead of rescanning on every scroll.
    const file = this.host.app.vault.getAbstractFileByPath(binding.path);
    let index: DocumentIndex | undefined;
    try { index = file ? await this.host.getIndex(binding.path) : undefined; }
    catch { /* A disappearing note should cancel only this interaction. */ }
    if (generation !== pane.generation || activation !== this.activation || this.active !== binding) return;
    if (!this.valid(binding)) { this.cancel(pane); this.schedule(pane); return; }
    if (!index || this.host.app.vault.getAbstractFileByPath(binding.path) !== file) {
      this.cancel(pane); this.schedule(pane); return;
    }
    const heading = matchRows(outlineRows(pane), index, pane.view).get(binding.row);
    if (!heading) { this.cancel(pane); return; }
    binding.heading = heading;
    const origin = this.origin(pane, binding.path);
    const ref: PreviewReference = { kind: 'heading', key: heading.key, label: heading.label,
      linkpath: origin.path === binding.path ? '' : binding.path, headingFrom: heading.from };
    if (mode === 'hover') this.host.previews.queue(binding.button, ref, origin);
    else await this.host.previews.open(binding.button, ref, origin, mode === 'keyboard');
  }

  private valid(binding: Binding): boolean {
    const { pane } = binding;
    const explicit = filePath(pane.view.file) ?? filePath(safely(() => pane.view.getState?.().file));
    return !this.disposed && !this.host.isMobile && this.host.settings.headingLinks
      && isOutline(pane.view)
      && (!explicit || explicit === binding.path)
      && this.panes.get(pane.view) === pane && pane.bindings.get(binding.row) === binding
      && pane.root.contains(binding.row) && binding.button.isConnected;
  }

  private trackPointer(pane: Pane, event: PointerEvent, moving = false): void {
    if (event.pointerType === 'touch') return;
    const next = { x: event.clientX, y: event.clientY };
    if ((pane.pointer && (pane.pointer.x !== next.x || pane.pointer.y !== next.y))
      || (moving && (event.movementX !== 0 || event.movementY !== 0))) pane.hoverBlocked = false;
    pane.pointer = next;
  }

  private hoverAllowed(pane: Pane, event: PointerEvent): boolean {
    this.trackPointer(pane, event);
    return !pane.hoverBlocked && !event.buttons && event.pointerType !== 'touch';
  }

  private origin(pane: Pane, targetPath: string): ReferenceOrigin {
    const active = this.host.app.workspace.getActiveViewOfType(MarkdownView);
    const owner = this.owner(pane.view);
    const view = active ?? (owner instanceof MarkdownView ? owner : undefined);
    const path = filePath(view?.file) ?? filePath(this.host.app.workspace.getActiveFile()) ?? targetPath;
    const cm = view ? this.host.cmForView(view) : undefined;
    const from = cm?.state.selection.main.head ?? 0;
    return { path, from, to: from, cm, view };
  }
}

function outlineRows(pane: Pane): Row[] {
  const native = nativeItems(pane.view);
  const byElement = new Map(native.filter(item => item.selfEl).map(item => [item.selfEl!, item]));
  return [...pane.root.querySelectorAll<HTMLElement>('.tree-item-self')].map(el => {
    const item = byElement.get(el), path: string[] = [];
    if (item) {
      const seen = new Set<unknown>();
      for (let current: NativeItem | undefined = item; current && !seen.has(current); current = asNative(current.parent)) {
        seen.add(current);
        if (typeof current.heading?.heading === 'string') path.unshift(normalize(current.heading.heading));
      }
    }
    if (!path.length) {
      let tree = el.closest('.tree-item');
      while (tree && pane.root.contains(tree)) {
        const self = [...tree.children].find(child => child.classList.contains('tree-item-self')) as HTMLElement | undefined;
        if (self) path.unshift(normalize(rowLabel(self)));
        tree = tree.parentElement?.closest('.tree-item') ?? null;
      }
    }
    const label = rowLabel(el);
    if (!path.length) path.push(normalize(label));
    const level = item?.heading?.level ?? numberAttribute(el, 'data-level') ?? numberAttribute(el, 'aria-level');
    return { el, label, path, level, native: item };
  }).filter(row => Boolean(row.label));
}

function matchRows(rows: Row[], index: DocumentIndex, view: OutlineView): Map<HTMLElement, HeadingTarget> {
  const headings = index.headings, result = new Map<HTMLElement, HeadingTarget>();
  const native = nativeItems(view);
  const same = (label: string, level: number | undefined, heading: HeadingTarget) =>
    normalize(label) === normalize(heading.label) && (level === undefined || level === heading.level);
  if (native.length === headings.length && native.every((item, at) =>
    typeof item.heading?.heading === 'string' && same(item.heading.heading, item.heading.level, headings[at]))) {
    const positions = new Map(native.map((item, at) => [item.selfEl, headings[at]]));
    for (const row of rows) { const heading = positions.get(row.el); if (heading) result.set(row.el, heading); }
    if (result.size === rows.length) return result;
  }
  if (rows.length === headings.length && rows.every((row, at) => same(row.label, row.level, headings[at]))) {
    rows.forEach((row, at) => result.set(row.el, headings[at]));
    return result;
  }
  const paths = new Map<HeadingTarget, string[]>(), stack: HeadingTarget[] = [];
  for (const heading of headings) {
    while (stack.length && stack.at(-1)!.level >= heading.level) stack.pop();
    stack.push(heading); paths.set(heading, stack.map(item => normalize(item.label)));
  }
  const candidates = new Map<Row, HeadingTarget[]>();
  for (const row of rows) {
    if (result.has(row.el)) continue;
    let choices = headings.filter(heading => same(row.native?.heading?.heading ?? row.label, row.level, heading));
    const matchingPath = choices.filter(heading => {
      const path = paths.get(heading)!;
      return row.path.length > 1 && row.path.length === path.length && row.path.every((label, at) => label === path[at]);
    });
    if (matchingPath.length) choices = matchingPath;
    const position = row.native?.heading?.position?.start;
    const offset = position?.offset ?? numberAttribute(row.el, 'data-offset');
    const line = position?.line ?? numberAttribute(row.el, 'data-line');
    if (offset !== undefined || line !== undefined) {
      const exact = choices.filter(heading => (offset === undefined || heading.from === offset) && (line === undefined || heading.line === line));
      if (exact.length === 1) choices = exact;
    }
    candidates.set(row, choices);
    if (choices.length === 1) result.set(row.el, choices[0]);
  }
  // A complete duplicate group can be matched in real DOM/source order. A
  // virtualized or filtered subset cannot safely claim its first occurrence.
  for (const [row, choices] of candidates) if (choices.length > 1 && !result.has(row.el)) {
    const group = rows.filter(other => {
      const list = candidates.get(other);
      return list?.length === choices.length && list.every((heading, at) => heading === choices[at]);
    });
    if (group.length === choices.length) group.forEach((item, at) => result.set(item.el, choices[at]));
  }
  return result;
}

function nativeItems(view: OutlineView): NativeItem[] {
  return Array.isArray(view.cachedHeadingDom) ? view.cachedHeadingDom.map(asNative).filter((item): item is NativeItem => Boolean(item)) : [];
}
function asNative(value: unknown): NativeItem | undefined {
  return value && typeof value === 'object' && 'heading' in value ? value as NativeItem : undefined;
}
function rowLabel(row: HTMLElement): string {
  const supplied = row.getAttribute('data-heading');
  if (supplied) return supplied.trim();
  const inner = [...row.children].find(child => child.classList.contains('tree-item-inner'));
  return (inner?.textContent ?? '').trim();
}
function normalize(label: string): string {
  return label.replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_all, path: string, alias?: string) => alias ?? path)
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/<[^>]*>/g, '')
    .replace(/\\([\\`*_{}[\]()#+\-.!>])/g, '$1').replace(/[*_`~]/g, '').replace(/\s+/g, ' ').trim();
}
function numberAttribute(element: HTMLElement, name: string): number | undefined {
  const value = element.getAttribute(name);
  if (value === null || !/^\d+$/.test(value)) return;
  return Number(value);
}
function filePath(value: unknown): string | undefined {
  if (typeof value === 'string' && value) return value;
  if (value && typeof value === 'object' && 'path' in value && typeof value.path === 'string') return value.path || undefined;
}
function isOutline(view: OutlineView): boolean {
  if (view.getViewType) return safely(() => view.getViewType!()) === 'outline';
  return Boolean((view.contentEl ?? view.containerEl)?.closest('[data-type="outline"]'));
}
function safely<T>(read: () => T): T | undefined { try { return read(); } catch { return; } }
function isNode(value: unknown): value is Node { return Boolean(value && typeof value === 'object' && 'nodeType' in value); }
function isElement(value: unknown): value is HTMLElement { return isNode(value) && value.nodeType === 1; }
function externalMutation(record: MutationRecord, pane: Pane): boolean {
  const parent = isElement(record.target) ? record.target : record.target.parentElement;
  if (parent?.closest('.reflo-outline-trigger')) return false;
  if (record.type !== 'childList') return true;
  if ([...record.addedNodes, ...record.removedNodes].some(node =>
    !isElement(node) || !node.classList.contains('reflo-outline-trigger'))) return true;
  // Ignore our own installation/removal, but repair a live native row that
  // discarded its trigger while retaining the row and its heading metadata.
  if (!isElement(record.target)) return false;
  const binding = pane.bindings.get(record.target);
  return Boolean(binding && pane.root.contains(binding.row) && binding.button.parentElement !== binding.row
    && [...record.removedNodes].includes(binding.button));
}
