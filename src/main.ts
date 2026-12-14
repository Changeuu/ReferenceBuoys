import { t, currentLanguage, setLanguage } from './i18n';
import { RenameMonitor } from './rename';
import { attachTargetMentions } from './ui/target-mentions';
import { GraphWorkspace } from './ui/graph-view';
import { getLanguage, requireApiVersion, Plugin, Platform, resolveSubpath, type WorkspaceLeaf, MarkdownView, TFile, Notice, Menu, editorInfoField, type Editor, type MarkdownPostProcessorContext } from 'obsidian';
import { ChangeSet } from '@codemirror/state';
import { EditorView, type ViewUpdate } from '@codemirror/view';
import { indexDocument, contextExcerpt, parseReference, REFERENCE_PATTERN } from './core/parser';
import { displayReference, type DocumentIndex, type Reference } from './core/model';
import { contiguousEdit, mapReturnPoint, type ReturnPoint } from './core/anchors';
import { editorExtensions, flashEffect, indexField } from './editor';
import { ReferenceSettingsTab } from './settings';
import { loadSettings, type Settings } from './core/settings';
import { ReferenceSuggest } from './suggest';
import { PreviewManager, mathText, type ReferenceOrigin } from './ui/previews';
import { bindPreviewSource } from './ui/preview-source';
import { ReadingBookmarks } from './reading-bookmarks';
import { BuoyPanel } from './ui/buoys';
import { SelectionConverter } from './conversion';
import { HeadingLinks } from './heading-links';
import { OutlinePreviews } from './ui/outline';
import type { HeadingReference, NavigationTarget } from './core/headings';
import { TargetMarker } from './target-marker';
import { MobileSelectionActions } from './ui/mobile-selection';
import { numberedReferencePath, type LocatedTarget } from './folder-references';
import { MobileReferenceInput, modifiedInput } from './mobile-reference-input';
import type { FormulaMention } from './ui/formula-mentions';
import { createDetachedEl, createDetachedFragment, isDOMElement } from './ui/document-dom';
import type { Passage } from './ui/reading-position';

type JumpTarget = NavigationTarget | Passage | { kind: 'mention'; mention: FormulaMention };

export default class ReferenceBuoysPlugin extends Plugin {
  readonly isMobile = Platform.isMobile;
  settings: Settings = loadSettings(undefined);
  readonly points = new Map<string, ReturnPoint[]>();
  previews!: PreviewManager;
  bookmarks!: ReadingBookmarks;
  renames?: RenameMonitor;
  private graphs?: GraphWorkspace;
  private language = currentLanguage();
  private readonly targetEvents = new Map<Document, AbortController>();
  converter!: SelectionConverter;
  targetMarker!: TargetMarker;
  headingLinks!: HeadingLinks;
  private outline?: OutlinePreviews;
  private mobileSelection?: MobileSelectionActions;
  private mobileReferenceInput?: MobileReferenceInput;
  private originLeaves = new Map<number, WorkspaceLeaf>();
  private navigating = false;
  private followGeneration = 0;
  private cache = new Map<string, DocumentIndex>();
  private pendingIndexes = new Map<string, Promise<DocumentIndex | undefined>>();
  private referenceElements = new Map<HTMLElement, { ref: Reference; path: string }>();
  private statusGeneration = 0;
  private anchorSources = new Map<string, string>();
  private editors = new Map<EditorView, string>();
  private panels = new Map<MarkdownView, BuoyPanel>();
  private nextId = 1;
  private uiTimer?: number;
  private previewsPending = false;
  private statusPending = false;
  private previewPathsPending = new Set<string>();
  private disposed = false;
  private jumpGeneration = 0;

  async onload(): Promise<void> {
    const saved: unknown = await this.loadData();
    this.settings = loadSettings(saved);
    let locale: string | undefined;
    if (requireApiVersion('1.8.7')) locale = getLanguage();
    setLanguage(this.settings.language, locale);
    this.language = currentLanguage();
    const workspaceDocument = this.app.workspace.containerEl.ownerDocument;
    this.previews = new PreviewManager(this);
    this.bookmarks = new ReadingBookmarks(this);
    if (this.isMobile) this.mobileReferenceInput = new MobileReferenceInput(workspaceDocument, () => this.settings.penReadingMode);
    this.converter = new SelectionConverter(this);
    this.renames = new RenameMonitor(this);
    this.graphs = new GraphWorkspace(this);
    this.graphs.install();
    const attach = (doc: Document) => {
      if (this.targetEvents.has(doc)) return;
      const events = new AbortController();
      this.targetEvents.set(doc, events);
      attachTargetMentions(this, doc, events.signal);
    };
    attach(workspaceDocument);
    this.registerEvent(this.app.workspace.on('window-open', (_, win) => attach(win.document)));
    this.registerEvent(this.app.workspace.on('window-close', (_, win) => {
      this.targetEvents.get(win.document)?.abort(); this.targetEvents.delete(win.document);
    }));
    this.targetMarker = new TargetMarker(this);
    this.headingLinks = new HeadingLinks(this);
    if (!this.isMobile) this.outline = new OutlinePreviews(this);
    if (this.isMobile) this.mobileSelection = new MobileSelectionActions(this);
    this.addSettingTab(new ReferenceSettingsTab(this.app, this));
    this.registerEditorExtension(editorExtensions(this));
    this.registerEditorSuggest(new ReferenceSuggest(this));
    this.registerMarkdownPostProcessor((el, ctx) => this.postProcess(el, ctx));
    this.registerEvent(this.app.workspace.on('editor-menu', (menu, editor) => {
      if (editor.somethingSelected()) menu.addItem(item => item.setTitle(t('转换选中的引用', 'Convert selected reference')).setIcon('replace')
        .onClick(() => this.converter.convertEditor(editor)));
      if (editor.somethingSelected()) menu.addItem(item => item.setTitle(t('将选中内容设为引用目标', 'Mark selection as a reference target')).setIcon('bookmark-plus')
        .onClick(() => this.targetMarker.markEditor(editor)));
    }));
    this.registerEvent(this.app.workspace.on('layout-change', () => { this.refreshPanels(); this.outline?.refresh(); }));
    this.registerEvent(this.app.workspace.on('file-open', () => { this.outline?.refresh(); this.refreshPanels(); }));
    this.registerEvent(this.app.workspace.on('active-leaf-change', () => {
      if (!this.isMobile) this.previews.closeTransient();
      this.previews.setActivePath(this.app.workspace.getActiveFile()?.path);
      this.outline?.refresh();
      this.refreshPanels();
    }));
    this.registerEvent(this.app.vault.on('modify', file => { if (file instanceof TFile && file.extension === 'md') void this.externalChange(file); }));
    this.registerEvent(this.app.vault.on('create', file => {
      if (file instanceof TFile && file.extension === 'md') { this.previews.invalidateHistory(file.path); this.scheduleUI(true); }
    }));
    this.registerEvent(this.app.vault.on('rename', (file, old) => {
      this.bookmarks.rename(old, file.path);
      const points = this.points.get(old);
      if (points) { points.forEach(p => p.path = file.path); this.points.delete(old); this.points.set(file.path, points); }
      const index = this.cache.get(old);
      if (index) { this.cache.delete(old); this.cache.set(file.path, index); }
      const anchorSource = this.anchorSources.get(old);
      if (anchorSource !== undefined) { this.anchorSources.delete(old); this.anchorSources.set(file.path, anchorSource); }
      for (const [cm, path] of this.editors) if (path === old) this.editors.set(cm, file.path);
      for (const value of this.referenceElements.values()) if (value.path === old) value.path = file.path;
      this.pendingIndexes.clear();
      this.previews.rename(old, file.path); this.outline?.refresh(); this.scheduleUI(true); this.refreshPanels();
    }));
    this.registerEvent(this.app.vault.on('delete', file => {
      this.previews.invalidateHistory(file.path);
      this.bookmarks.invalidate(file.path);
      for (const point of this.points.get(file.path) ?? []) this.originLeaves.delete(point.id);
      this.points.delete(file.path); this.cache.delete(file.path); this.pendingIndexes.clear(); this.anchorSources.delete(file.path);
      this.scheduleUI(true); this.refreshPanels();
    }));
    this.registerDomEvent(workspaceDocument, 'keydown', event => { if (event.key === 'Escape') this.previews.escape(); });
    if (this.isMobile) {
      this.registerDomEvent(workspaceDocument, 'pointerdown', event => {
        if (isDOMElement(event.target) && !event.target.closest('.reflo-preview, .reflo-reference')) {
          this.previews.closeTransient();
        }
      }, { capture: true, passive: true });
    }
    this.registerDomEvent(workspaceDocument, 'scroll', event => {
      if (isDOMElement(event.target)) {
        if (event.target.closest('.reflo-preview')) return;
        // A swipe can start on a reference or while its target is still loading.
        if (this.isMobile && event.target.matches('.cm-scroller, .markdown-preview-view, .markdown-reading-view')) {
          this.previews.closeTransient();
        }
      }
      // Only temporary return arrows depend on where the reader stopped.
      // Native bookmarks move with the document, and new labels check themselves.
      if (this.points.size) this.scheduleUI(false, false);
    }, true);
    const workspaceWindow = workspaceDocument.defaultView;
    if (workspaceWindow) this.registerDomEvent(workspaceWindow, 'resize', () => this.scheduleUI());
    this.addCommand({ id: 'insert-reference', name: t('插入引用 @{}', 'Insert reference @{}'), editorCallback: editor => this.insertToken(editor, '@{}', 2) });
    this.addCommand({ id: 'insert-figure-label', name: t('插入图片编号标记', 'Insert figure label'), editorCallback: editor => this.insertToken(editor, '@#fig{}', 6) });
    this.addCommand({ id: 'insert-table-label', name: t('插入表格编号标记', 'Insert table label'), editorCallback: editor => this.insertToken(editor, '@#tab{}', 6) });
    this.addCommand({ id: 'insert-addon-label', name: t('插入通用附注编号标记', 'Insert note label'), editorCallback: editor => this.insertToken(editor, '@#add{}', 6) });
    this.addCommand({ id: 'insert-definition-label', name: t('插入定义编号标记', 'Insert definition label'), editorCallback: editor => this.insertToken(editor, '@#def{}', 6) });
    this.addCommand({ id: 'insert-theorem-label', name: t('插入定理编号标记', 'Insert theorem label'), editorCallback: editor => this.insertToken(editor, '@#thm{}', 6) });
    this.addCommand({ id: 'mark-selected-target', name: t('将选中内容设为引用目标', 'Mark selection as a reference target'), editorCallback: editor => this.targetMarker.markEditor(editor) });
    this.addCommand({ id: 'convert-selected-reference', name: t('转换选中的引用', 'Convert selected reference'), editorCallback: editor => this.converter.convertEditor(editor) });
    this.addCommand({ id: 'return-to-buoy', name: t('返回上一个浮标', 'Return to previous buoy'), checkCallback: checking => {
      const view = this.app.workspace.getActiveViewOfType(MarkdownView);
      const path = view?.file?.path;
      const points = this.returnPoints();
      if (!view || !path || !points?.length) return false;
      if (!checking) void this.returnTo(points.at(-1)!, view);
      return true;
    } });
    this.addCommand({ id: 'clear-note-buoys', name: t('清除此篇笔记的返回浮标', 'Clear return buoys in this note'), callback: () => {
      const path = this.app.workspace.getActiveFile()?.path;
      if (path) this.clearBuoys(path);
    } });
    this.app.workspace.onLayoutReady(() => {
      if (!this.disposed) { this.refreshPanels(); this.outline?.refresh(); }
    });
  }
  onunload(): void {
    this.disposed = true; this.jumpGeneration++; this.followGeneration++;
    if (this.uiTimer !== undefined) window.clearTimeout(this.uiTimer);
    this.renames?.destroy(); this.graphs?.destroy();
    for (const events of this.targetEvents.values()) events.abort();
    this.targetEvents.clear();
    this.outline?.destroy();
    this.previews?.destroy();
    this.converter?.destroy();
    this.targetMarker?.destroy();
    this.headingLinks?.destroy();
    this.mobileSelection?.destroy(); this.mobileSelection = undefined;
    this.mobileReferenceInput?.destroy(); this.mobileReferenceInput = undefined;
    this.originLeaves.clear();
    for (const [view, panel] of this.panels) { panel.destroy(); view.contentEl.classList.remove('reflo-body-math-scroll'); }
    this.panels.clear(); this.points.clear(); this.cache.clear(); this.pendingIndexes.clear(); this.referenceElements.clear(); this.statusGeneration++;
    this.anchorSources.clear(); this.editors.clear();
  }
  async saveSettings(): Promise<void> {
    this.previews.invalidateHistory();
    if (currentLanguage() !== this.language) {
      this.language = currentLanguage();
      for (const editor of this.editors.keys()) if (editor.dom.isConnected) editor.dispatch({});
      for (const [element, {ref}] of this.referenceElements) if (element.isConnected) element.textContent = displayReference(ref);
      this.graphs?.changed();
    }
    this.refreshPanels();
    this.outline?.refresh();
    await this.saveData({ settings: this.settings });
  }

  private insertToken(editor: Editor, text: string, cursorOffset: number): void {
    const cursor = editor.getCursor('from');
    editor.replaceSelection(text);
    editor.setCursor({ line: cursor.line, ch: cursor.ch + cursorOffset });
    editor.focus();
  }
  observeEditor(cm: EditorView): void {
    const path = cm.state.field(editorInfoField, false)?.file?.path;
    if (!path) return;
    this.editors.set(cm, path);
    const index = cm.state.field(indexField, false);
    if (index) {
      if (this.cache.get(path) !== index) this.pendingIndexes.delete(path);
      this.cache.set(path, index); if (!this.anchorSources.has(path)) this.anchorSources.set(path, index.source);
      this.pruneIndexes();
    }
    this.mobileSelection?.refresh();
  }
  forgetEditor(cm: EditorView): void { this.editors.delete(cm); this.pruneIndexes(); }
  private pruneIndexes(): void {
    if (this.cache.size <= 12) return;
    const live = new Set(this.editors.values());
    for (const path of this.cache.keys()) {
      if (this.cache.size <= 12) break;
      if (live.has(path) || this.points.get(path)?.length || this.previews?.usesPath(path)) continue;
      this.cache.delete(path);
      this.anchorSources.delete(path);
    }
  }
  editorChanged(update: ViewUpdate): void {
    const path = update.state.field(editorInfoField, false)?.file?.path;
    if (!path) return;
    const oldPath = this.editors.get(update.view);
    const oldSource = update.startState.field(indexField).source;
    const current = this.anchorSources.get(path);
    // A second pane receives the same edit too; map each file's anchors only once.
    if (oldPath === path && (current === undefined || current === oldSource)) {
      this.mapPositions(path, update.changes, update.state.field(indexField).source);
      this.bookmarks.mapEdit(path, update.startState.doc, update.state.doc, update.changes);
    }
    this.editors.set(update.view, path);
    this.cache.set(path, update.state.field(indexField));
    this.pendingIndexes.delete(path);
    this.anchorSources.set(path, update.state.field(indexField).source);
    if (oldPath !== path) this.pruneIndexes();
    this.mobileSelection?.refresh();
    this.graphs?.changed(path);
    this.updatePointDescriptions(path);
    this.scheduleUI(path);
  }
  private mapPositions(path: string, changes: ChangeSet, source?: string): void {
    for (const point of this.points.get(path) ?? []) mapReturnPoint(point, changes);
    this.previews?.mapPositions(path, changes, source);
  }
  private updatePointDescriptions(path: string): void {
    const source = this.cache.get(path)?.source;
    if (source === undefined) return;
    for (const point of this.points.get(path) ?? []) if (!point.lost) {
      point.excerpt = contextExcerpt(source, point.from);
      point.heading = headingAt(source, point.from);
    }
  }
  getEditorIndex(editor: Editor, path: string): DocumentIndex {
    const source = editor.getValue();
    const current = this.cache.get(path);
    if (current?.source === source) return current;
    const index = indexDocument(source); this.pendingIndexes.delete(path); this.cache.set(path, index); return index;
  }
  async getIndex(path: string, retain = true): Promise<DocumentIndex | undefined> {
    if (this.disposed) return;
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) return;
    for (const [cm, candidate] of this.editors) if (candidate === path && cm.dom.isConnected
      && cm.state.field(editorInfoField, false)?.file?.path === path) {
      const index = cm.state.field(indexField, false);
      if (index) return index;
    }
    const cached = this.cache.get(path);
    if (cached) { this.cache.delete(path); this.cache.set(path, cached); return cached; }
    const existing = this.pendingIndexes.get(path);
    if (existing) return existing;
    // A one-off folder lookup only needs matching passages. Keep unopened
    // textbooks out of the long-lived preview cache.
    if (!retain) {
      const source = await this.app.vault.cachedRead(file);
      if (this.disposed || this.app.vault.getAbstractFileByPath(path) !== file) return;
      return this.cache.get(path) ?? indexDocument(source);
    }
    const pending: Promise<DocumentIndex | undefined> = this.app.vault.cachedRead(file).then(source => {
      if (this.disposed || this.app.vault.getAbstractFileByPath(path) !== file) return undefined;
      if (this.pendingIndexes.get(path) !== pending) return this.getIndex(path);
      const index = indexDocument(source);
      this.cache.set(path, index); this.pruneIndexes(); return index;
    }).finally(() => { if (this.pendingIndexes.get(path) === pending) this.pendingIndexes.delete(path); });
    this.pendingIndexes.set(path, pending);
    return pending;
  }
  async referenceTargets(originPath: string, key: string, noteName?: string): Promise<LocatedTarget[]> {
    const path = numberedReferencePath(originPath, noteName);
    if (!path) return [];
    const index = await this.getIndex(path);
    return (index?.byKey.get(key) ?? []).map(target => ({ path, target }));
  }
  private async externalChange(file: TFile): Promise<void> {
    if (this.disposed) return;
    if ([...this.editors].some(([cm, path]) => path === file.path && cm.dom.isConnected)) return;
    this.previews.invalidateHistory(file.path);
    this.bookmarks.invalidate(file.path);
    const before = this.cache.get(file.path);
    this.cache.delete(file.path); this.pendingIndexes.delete(file.path);
    // Files outside the folders in use need no content read or index.
    if (!before) { this.scheduleUI(file.path); return; }
    // Share the guarded read path: another modify or an editor opened during the
    // read must win over this older asynchronous request.
    const index = await this.getIndex(file.path);
    if (!index || this.disposed || this.app.vault.getAbstractFileByPath(file.path) !== file) return;
    const source = index.source;
    const anchorSource = this.anchorSources.get(file.path);
    if (anchorSource === undefined || anchorSource === before.source) {
      const edit = contiguousEdit(before.source, source);
      if (edit) this.mapPositions(file.path, ChangeSet.of(edit, before.source.length), source);
    }
    this.anchorSources.set(file.path, source);
    this.updatePointDescriptions(file.path); this.scheduleUI(file.path); this.refreshPanels();
  }
  cmForView(view: MarkdownView): EditorView | undefined {
    return [...this.editors.keys()].find(cm => cm.dom.isConnected && view.contentEl.contains(cm.dom));
  }
  cmForEditor(editor: Editor): EditorView | undefined {
    return [...this.editors.keys()].find(cm => cm.dom.isConnected && cm.state.field(editorInfoField, false)?.editor === editor);
  }
  private viewForOrigin(origin: ReferenceOrigin): MarkdownView | undefined {
    const leaves = this.app.workspace.getLeavesOfType('markdown');
    if (origin.view?.file?.path === origin.path && leaves.some(leaf => leaf.view === origin.view)) return origin.view;
    if (origin.cm?.dom.isConnected) {
      const view = leaves.find(leaf => leaf.view instanceof MarkdownView && leaf.view.file?.path === origin.path && leaf.view.contentEl.contains(origin.cm!.dom))?.view;
      if (view instanceof MarkdownView) return view;
    }
    const active = this.app.workspace.getActiveViewOfType(MarkdownView);
    if (active?.file?.path === origin.path) return active;
    const view = leaves.find(leaf => leaf.view instanceof MarkdownView && leaf.view.file?.path === origin.path)?.view;
    return view instanceof MarkdownView ? view : undefined;
  }

  bindReference(el: HTMLElement, ref: Reference, path: string, cm?: EditorView): void {
    this.referenceElements.set(el, { ref, path });
    this.scheduleUI();
    const origin = (): ReferenceOrigin => ({ path: cm?.state.field(editorInfoField, false)?.file?.path
      ?? this.referenceElements.get(el)?.path ?? path, from: ref.from, to: ref.to, cm });
    el.addEventListener('pointerdown', event => {
      if (event.button !== 0 || (this.isMobile && this.settings.penReadingMode && modifiedInput(event))) return;
      if (event.pointerType !== 'touch') event.preventDefault();
      if (this.isMobile && this.settings.penReadingMode) event.stopPropagation();
    });
    el.addEventListener('mousedown', event => {
      if (this.isMobile && this.settings.penReadingMode && event.button === 0 && !modifiedInput(event)) {
        event.preventDefault(); event.stopPropagation();
      }
    });
    if (!this.isMobile) {
      el.addEventListener('mouseenter', () => this.previews.queue(el, ref, origin()));
      el.addEventListener('mouseleave', event => this.previews.leaveSource(event.relatedTarget));
      el.addEventListener('focus', () => this.previews.queue(el, ref, origin()));
      el.addEventListener('blur', event => this.previews.leaveSource(event.relatedTarget));
    }
    el.addEventListener('click', event => {
      if (event.button !== 0) return;
      event.preventDefault(); event.stopPropagation();
      if (event.shiftKey && cm) { this.editReference(cm, ref); return; }
      if (this.isMobile && this.settings.penReadingMode && modifiedInput(event)) return;
      this.activateReference(el, ref, origin(), event);
    });
    el.addEventListener('contextmenu', event => {
      if (!cm) return;
      event.preventDefault();
      const menu = new Menu();
      menu.addItem(item => item.setTitle(t('编辑引用', 'Edit reference')).setIcon('pencil').onClick(() => this.editReference(cm, ref)));
      menu.addItem(item => item.setTitle(t('预览引用', 'Preview reference')).setIcon('scan-eye').onClick(() => { this.previewReference(el, ref, origin()); }));
      menu.showAtMouseEvent(event);
    });
  }
  activateReference(el: HTMLElement, ref: Reference | HeadingReference, origin: ReferenceOrigin, event?: MouseEvent): void {
    if (this.isMobile) {
      const action = event && this.mobileReferenceInput ? this.mobileReferenceInput.activation(event, el) : 'preview';
      if (action === 'ignore') return;
      if (action === 'preview') { this.previewReference(el, ref, origin); return; }
    }
    // Keep an active jump if a second finger tap arrives while its tab is opening.
    if (this.navigating) return;
    if (ref.kind === 'heading') void this.followHeading(el, ref, origin);
    else void this.followReference(el, ref, origin);
  }
  private previewReference(el: HTMLElement, ref: Reference | HeadingReference, origin: ReferenceOrigin): void {
    // A pen preview supersedes an earlier finger's still-pending target lookup.
    this.followGeneration++;
    void this.previews.open(el, ref, origin);
  }
  private editReference(cm: EditorView, ref: Reference): void {
    this.previews.closeTransient();
    const opening = cm.state.doc.sliceString(ref.from, ref.to).lastIndexOf('{');
    cm.dispatch({ selection: { anchor: ref.from + opening + 1, head: ref.to - 1 } }); cm.focus();
  }
  private async followReference(el: HTMLElement, ref: Reference, origin: ReferenceOrigin): Promise<void> {
    const generation = ++this.followGeneration;
    this.previews.closeTransient();
    const candidates = await this.referenceTargets(origin.path, ref.key, ref.noteName);
    if (this.disposed || generation !== this.followGeneration || !el.isConnected) return;
    if (origin.cm && origin.cm.state.field(editorInfoField, false)?.file?.path !== origin.path) return;
    if (candidates.length !== 1) { await this.previews.open(el, ref, origin); return; }
    this.previews.closeTransient();
    await this.jump(candidates[0].target, origin, candidates[0].path, generation);
  }

  headingPath(linkpath: string, sourcePath: string): string | undefined {
    if (!linkpath) return sourcePath;
    const file = this.app.metadataCache.getFirstLinkpathDest(linkpath, sourcePath);
    return file?.extension === 'md' ? file.path : undefined;
  }
  navigationTargets(index: DocumentIndex | undefined, key: string, headingFrom?: number): NavigationTarget[] {
    if (!index) return [];
    if (headingFrom !== undefined) {
      const heading = index.headings.find(h => h.from === headingFrom && h.key === key);
      return heading ? [{ ...heading, exact: true }] : [];
    }
    if (!key.startsWith('heading\u0000')) return index.byKey.get(key) ?? [];
    // Use Obsidian's heading matching rules (including nested paths and formatted headings),
    // with positions parsed from the live buffer rather than a potentially stale metadata cache.
    const result = resolveSubpath({ headings: index.headings.map(h => ({
      heading: h.label, level: h.level, position: {
        start: { line: h.line, col: 0, offset: h.from },
        end: { line: h.line, col: h.focus.to - h.from, offset: h.focus.to }
      }
    })) }, '#' + key.slice('heading\u0000'.length));
    if (result?.type !== 'heading') return [];
    const target = index.headings.find(h => h.from === result.current.position.start.offset);
    return target ? [{ ...target, key }] : [];
  }
  async followHeading(el: HTMLElement, ref: HeadingReference, origin: ReferenceOrigin): Promise<void> {
    const generation = ++this.followGeneration;
    this.previews.closeTransient();
    const path = this.headingPath(ref.linkpath, origin.path);
    const target = path ? this.navigationTargets(await this.getIndex(path), ref.key)[0] : undefined;
    if (this.disposed || generation !== this.followGeneration || !el.isConnected || !this.settings.headingLinks) return;
    if (origin.cm && origin.cm.state.field(editorInfoField, false)?.file?.path !== origin.path) return;
    if (!target) { await this.previews.open(el, ref, origin); return; }
    this.previews.closeTransient();
    await this.jump(target, origin, path, generation);
  }
  originForPreview(origin: ReferenceOrigin): ReferenceOrigin {
    const view = this.app.workspace.getActiveViewOfType(MarkdownView);
    if (!view?.file || view.file.path === origin.path) return origin;
    const cm = this.cmForView(view);
    const from = cm ? cm.lineBlockAtHeight(cm.scrollDOM.scrollTop).from : view.editor.posToOffset(view.editor.getCursor());
    return { path: view.file.path, from, to: from, cm, view };
  }
  returnPoints(): ReturnPoint[] { return [...this.points.values()].flat().sort((a, b) => a.id - b.id); }

  siblingMarkdownPaths(targetPath: string): string[] {
    const file = this.app.vault.getAbstractFileByPath(targetPath);
    if (!(file instanceof TFile) || !file.parent) return [];
    return file.parent.children.filter((child): child is TFile =>
      child instanceof TFile && child.extension.toLowerCase() === 'md').map(child => child.path);
  }

  async jump(target: JumpTarget, origin: ReferenceOrigin, targetPath = origin.path, request?: number): Promise<boolean> {
    if (this.navigating || this.disposed) return false;
    const generation = request ?? ++this.followGeneration;
    if (generation !== this.followGeneration) return false;
    this.navigating = true;
    try { return Boolean(await this.performJump(target, origin, targetPath, () => !this.disposed && generation === this.followGeneration)); }
    catch (error) { console.error('Reference Buoys: navigation failed', error); new Notice(t('无法打开目标笔记，请重试。', 'Could not open the target note. Please try again.')); return false; }
    finally { this.navigating = false; }
  }
  private resolveJumpTarget(index: DocumentIndex | undefined, target: JumpTarget) {
    if (target.kind === 'passage') {
      if (!index || !target.raw || index.source.slice(target.from, target.to) !== target.raw) return;
      return { ...target, label: '', focus: { from: target.from, to: target.to },
        line: index.source.slice(0, target.from).split('\n').length - 1 };
    }
    if (target.kind === 'mention') {
      if (!index) return;
      const hit = target.mention;
      const ref = index.references.find(r => !r.definition && r.key === hit.key && r.from === hit.from && r.to === hit.to);
      if (!ref || index.source.slice(ref.from, ref.to) !== hit.raw || numberedReferencePath(hit.path, ref.noteName) !== hit.targetPath) return;
      return { kind: 'mention' as const, label: ref.label, from: ref.from, to: ref.to, focus: ref,
        line: index.source.slice(0, ref.from).split('\n').length - 1 };
    }
    const candidates = this.navigationTargets(index, target.key, target.kind === 'heading' && target.exact ? target.from : undefined);
    return candidates.length === 1 ? candidates[0] : candidates.find(t => t.from === target.from);
  }

  private async performJump(target: JumpTarget, origin: ReferenceOrigin, targetPath: string, currentRequest: () => boolean): Promise<true | void> {
    let view = this.viewForOrigin(origin);
    if (!view) {
      const file = this.app.vault.getAbstractFileByPath(origin.path);
      if (!(file instanceof TFile)) { new Notice(t('这篇笔记已不存在。', 'This note no longer exists.')); return; }
      const leaf = this.app.workspace.getLeaf(false);
      if (!currentRequest()) return;
      await leaf.openFile(file);
      if (!currentRequest()) return;
      if (leaf.view instanceof MarkdownView) view = leaf.view;
    }
    if (!view?.file) return;
    const index = await this.getIndex(origin.path);
    const destinationIndex = targetPath === origin.path ? index : await this.getIndex(targetPath);
    if (target.kind === 'mention') {
      const hit = target.mention;
      const definitionIndex = hit.targetPath === targetPath ? destinationIndex : await this.getIndex(hit.targetPath);
      const definitions = definitionIndex?.byKey.get(hit.key);
      if (!definitions?.some(item => definitions.length === 1 || item.from === hit.targetFrom)) return;
    }
    const current = this.resolveJumpTarget(destinationIndex, target);
    if (!currentRequest() || view.file?.path !== origin.path) return;
    if (!current || !index || !destinationIndex) {
      if (target.kind !== 'mention') new Notice(t('目标已变化，请重新预览后跳转。', 'The target changed. Preview it again before jumping.'));
      return;
    }
    const cm = view.getMode() === 'source' ? this.cmForView(view) : undefined;
    let safeFrom = Math.max(0, Math.min(origin.from, index.source.length));
    let safeTo = Math.max(safeFrom, Math.min(origin.to, index.source.length));
    let viewportFrom = safeFrom, viewportOffset = 0, scrollLeft = 0;
    let cursorAnchor = safeFrom, cursorHead = safeFrom;
    if (cm) {
      const block = cm.lineBlockAtHeight(cm.scrollDOM.scrollTop);
      viewportFrom = block.from;
      viewportOffset = cm.scrollDOM.scrollTop - block.top;
      scrollLeft = cm.scrollDOM.scrollLeft;
      const selection = cm.state.selection.main;
      const rect = cm.coordsAtPos(selection.head);
      const scrollRect = cm.scrollDOM.getBoundingClientRect();
      const originRect = cm.coordsAtPos(safeFrom);
      if (!originRect || originRect.bottom < scrollRect.top || originRect.top > scrollRect.bottom) {
        // A pinned preview may be used after the author has scrolled elsewhere.
        // Leave a return point at the place they are now reading, not at an offscreen old link.
        const currentPos = cm.posAtCoords({ x: Math.max(cm.contentDOM.getBoundingClientRect().left, scrollRect.left) + 15,
          y: scrollRect.top + Math.min(90, scrollRect.height / 3) });
        safeFrom = currentPos ?? viewportFrom;
        safeTo = Math.max(safeFrom, cm.state.doc.lineAt(safeFrom).to);
        cursorAnchor = safeFrom; cursorHead = safeFrom;
      }
      if (rect && rect.top >= scrollRect.top && rect.bottom <= scrollRect.bottom) {
        cursorAnchor = selection.anchor; cursorHead = selection.head;
      }
    } else viewportOffset = view.contentEl.querySelector('.markdown-preview-view')?.scrollTop ?? 0;
    const points = this.points.get(origin.path) ?? [];
    const point: ReturnPoint = {
      id: this.nextId++, path: origin.path, from: safeFrom, to: safeTo,
      cursorAnchor, cursorHead, viewportFrom, viewportOffset, scrollLeft,
      excerpt: contextExcerpt(index.source, safeFrom), heading: headingAt(index.source, safeFrom), lost: false
    };
    const originLeaf = view.leaf;
    if (targetPath !== origin.path) {
      const file = this.app.vault.getAbstractFileByPath(targetPath);
      if (!(file instanceof TFile)) { new Notice(t('目标笔记已不存在。', 'The target note no longer exists.')); return; }
      const destinationLeaf = this.app.workspace.getLeaf('tab');
      try {
        await destinationLeaf.openFile(file, { active: false, eState: { line: current.line } });
      } catch (error) {
        // Clean up only the empty tab created by this jump, never an existing note.
        if (destinationLeaf.view.getViewType() === 'empty') destinationLeaf.detach();
        throw error;
      }
      if (!currentRequest()) {
        if (destinationLeaf.view instanceof MarkdownView && destinationLeaf.view.file?.path === targetPath
          && destinationLeaf !== this.app.workspace.getActiveViewOfType(MarkdownView)?.leaf) destinationLeaf.detach();
        return;
      }
      if (!(destinationLeaf.view instanceof MarkdownView) || destinationLeaf.view.file?.path !== targetPath) return;
      view = destinationLeaf.view;
    }
    points.push(point); this.points.set(origin.path, points);
    this.originLeaves.set(point.id, originLeaf);
    this.app.workspace.setActiveLeaf(view.leaf, { focus: !this.isMobile });
    this.jumpGeneration++;
    const destinationCM = this.cmForView(view);
    if (destinationCM && view.getMode() === 'source') {
      const cm = destinationCM;
      // Keep the caret outside the math source so Live Preview continues rendering the formula.
      const prose = current.kind === 'passage' && !current.raw.startsWith('$');
      const cursor = current.kind === 'heading' || prose ? current.focus.from
        : current.kind === 'mention' ? current.to
        : Math.min(current.to + (destinationIndex.source[current.to] === '\n' ? 1 : 0), cm.state.doc.length);
      cm.dispatch({ selection: { anchor: cursor }, effects: [EditorView.scrollIntoView(current.focus.from, { y: 'center' }), flashEffect.of(current.focus)] });
      this.flashRendered(view, current);
      this.clearFlashLater(cm);
    } else {
      view.setEphemeralState({ line: current.line });
      this.flashRendered(view, current);
    }
    this.previews.setActivePath(targetPath);
    this.refreshPanels();
    return true;
  }

  async returnTo(point: ReturnPoint, preferred?: MarkdownView): Promise<void> {
    if (this.navigating || this.disposed) return;
    this.navigating = true;
    try { await this.performReturn(point, preferred); }
    catch (error) { console.error('Reference Buoys: return failed', error); new Notice(t('无法返回原笔记，浮标已保留。', 'Could not return to the note. The buoy is still available.')); }
    finally { this.navigating = false; }
  }
  private async performReturn(point: ReturnPoint, preferred?: MarkdownView): Promise<void> {
    const file = this.app.vault.getAbstractFileByPath(point.path);
    if (!(file instanceof TFile)) { new Notice(t('原笔记已不存在。', 'The original note no longer exists.')); return; }
    const original = this.originLeaves.get(point.id);
    const liveOriginal = original && this.app.workspace.getLeavesOfType('markdown').includes(original) ? original : undefined;
    let view = liveOriginal?.view instanceof MarkdownView && liveOriginal.view.file?.path === point.path
      ? liveOriginal.view : liveOriginal ? undefined : this.viewForOrigin({ path: point.path, from: point.from, to: point.to });
    if (!view) {
      const leaf = liveOriginal ?? preferred?.leaf ?? this.app.workspace.getLeaf(false);
      await leaf.openFile(file);
      if (this.disposed) return;
      if (leaf.view instanceof MarkdownView && leaf.view.file?.path === point.path) view = leaf.view;
    }
    if (!view) return;
    this.previews.closeTransient();
    this.app.workspace.setActiveLeaf(view.leaf, { focus: !this.isMobile });
    const cm = this.cmForView(view);
    const generation = ++this.jumpGeneration;
    if (cm && view.getMode() === 'source') {
      const bound = (pos: number) => Math.max(0, Math.min(cm.state.doc.length, pos));
      cm.dispatch({ selection: { anchor: bound(point.cursorAnchor), head: bound(point.cursorHead) },
        effects: [EditorView.scrollIntoView(bound(point.viewportFrom), { y: 'start' }), flashEffect.of({ from: bound(point.from), to: bound(point.to) })] });
      const restore = () => {
        if (this.disposed || generation !== this.jumpGeneration || !cm.dom.isConnected || cm.state.field(editorInfoField, false)?.file?.path !== point.path) return;
        cm.requestMeasure({ read: () => cm.lineBlockAt(bound(point.viewportFrom)).top + point.viewportOffset,
          write: top => { if (generation === this.jumpGeneration) { cm.scrollDOM.scrollTop = top; cm.scrollDOM.scrollLeft = point.scrollLeft; } } });
      };
      restore();
      window.setTimeout(restore, 80);
      window.setTimeout(restore, 180);
      if (!this.isMobile) cm.focus();
      this.clearFlashLater(cm);
    } else {
      const offset = Math.min(point.from, view.editor.getValue().length);
      view.setEphemeralState({ line: view.editor.offsetToPos(offset).line });
      const restore = () => {
        if (this.disposed || generation !== this.jumpGeneration || view.file?.path !== point.path) return;
        const scroller = view.contentEl.querySelector('.markdown-preview-view');
        if (scroller) scroller.scrollTop = point.viewportOffset;
      };
      restore(); window.setTimeout(restore, 80); window.setTimeout(restore, 180);
    }
    if (point.lost) new Notice(t('出发处的原文已被删除，已返回附近位置。', 'The original text was removed. Returned to a nearby position.'));
    this.previews.setActivePath(point.path);
    this.removeBuoy(point);
  }
  scrollToBookmark(cm: EditorView, offset: number, row: { from: number; to: number }): void {
    this.jumpGeneration++;
    cm.dispatch({ effects: [EditorView.scrollIntoView(offset, { y: 'center' }),
      flashEffect.of({ from: row.from, to: row.to })] });
    this.clearFlashLater(cm);
  }
  private clearFlashLater(cm: EditorView): void {
    window.setTimeout(() => {
      if (!this.disposed && cm.dom.isConnected) cm.dispatch({ effects: flashEffect.of(null) });
    }, 1800);
  }
  private flashRendered(view: MarkdownView, target: { kind: JumpTarget['kind']; label: string; from: number }): void {
    if (target.kind === 'passage') return;
    const path = view.file?.path;
    window.setTimeout(() => {
      if (this.disposed || !path || view.file?.path !== path) return;
      if (target.kind === 'mention') {
        for (const [element, source] of this.referenceElements) {
          if (source.path === path && source.ref.from === target.from && view.contentEl.contains(element)) {
            element.addClass('reflo-target-flash');
            window.setTimeout(() => element.removeClass('reflo-target-flash'), 1800);
          }
        }
      }
      if (target.kind === 'equation') {
        const match = [...view.contentEl.querySelectorAll<HTMLElement>('mjx-container')].find(el =>
          [...el.querySelectorAll('mjx-mtd, mjx-mtext')].some(t => mathText(t).replace(/[()（）\s]/g, '') === target.label));
        if (match) {
          match.addClass('reflo-target-flash');
          window.setTimeout(() => match.removeClass('reflo-target-flash'), 1800);
        }
      }
    }, 100);
  }
  removeBuoy(point: ReturnPoint): void {
    this.originLeaves.delete(point.id);
    const remaining = (this.points.get(point.path) ?? []).filter(p => p.id !== point.id);
    if (remaining.length) this.points.set(point.path, remaining);
    else this.points.delete(point.path);
    this.refreshPanels();
  }
  clearBuoys(path?: string): void {
    for (const point of this.returnPoints()) if (!path || point.path === path) this.originLeaves.delete(point.id);
    if (path) this.points.delete(path);
    else this.points.clear();
    this.refreshPanels();
  }
  private scheduleUI(previews: boolean | string = false, statuses = true): void {
    this.statusPending ||= statuses;
    if (typeof previews === 'string') this.previewPathsPending.add(previews);
    else this.previewsPending ||= previews;
    if (this.uiTimer !== undefined) window.clearTimeout(this.uiTimer);
    this.uiTimer = window.setTimeout(() => {
      this.uiTimer = undefined;
      if (this.disposed) return;
      this.refreshPanels();
      if (this.previewsPending) this.previews.refresh();
      else for (const path of this.previewPathsPending) this.previews.refresh(path);
      if (this.statusPending) void this.refreshReferenceStatuses();
      this.statusPending = false;
      this.previewsPending = false;
      this.previewPathsPending.clear();
    }, 90);
  }
  private async refreshReferenceStatuses(): Promise<void> {
    const generation = ++this.statusGeneration;
    const groups = new Map<string | undefined, Array<{ el: HTMLElement; ref: Reference }>>();
    for (const [el, { ref, path }] of this.referenceElements) {
      if (!el.isConnected) { this.referenceElements.delete(el); continue; }
      const destination = numberedReferencePath(path, ref.noteName);
      const group = groups.get(destination) ?? [];
      group.push({ el, ref }); groups.set(destination, group);
    }
    await Promise.all([...groups].map(async ([path, group]) => {
      try {
        const index = path ? await this.getIndex(path) : undefined;
        if (this.disposed || generation !== this.statusGeneration) return;
        for (const { el, ref } of group) {
          if (!el.isConnected) continue;
          const count = index?.byKey.get(ref.key)?.length ?? 0;
          el.classList.toggle('is-missing', count === 0); el.classList.toggle('is-ambiguous', count > 1);
          if (count === 0) el.setAttribute('aria-description', ref.noteName ? t(`在「${ref.noteName}」中未找到目标`, `Target not found in ${ref.noteName}`) : t('当前笔记中未找到目标', 'Target not found in this note'));
          else if (count > 1) el.setAttribute('aria-description', t('存在重复编号', 'Duplicate label'));
          else el.removeAttribute('aria-description');
        }
      } catch (error) { console.error('Reference Buoys: reference status failed', error); }
    }));
  }
  refreshPanels(): void {
    if (this.disposed) return;
    this.mobileSelection?.refresh();
    const live = new Set<MarkdownView>();
    for (const leaf of this.app.workspace.getLeavesOfType('markdown')) if (leaf.view instanceof MarkdownView) {
      const view = leaf.view;
      live.add(view);
      view.contentEl.classList.toggle('reflo-body-math-scroll', this.settings.bodyMathScroll);
      if (!this.panels.has(view)) this.panels.set(view, new BuoyPanel(this, view));
      this.panels.get(view)!.render();
    }
    this.headingLinks?.refresh(live);
    for (const [view, panel] of this.panels) if (!live.has(view)) {
      panel.destroy(); view.contentEl.classList.remove('reflo-body-math-scroll'); this.panels.delete(view);
    }
  }

  private async postProcess(el: HTMLElement, ctx: MarkdownPostProcessorContext): Promise<void> {
    if (el.closest('.reflo-context-page')) return;
    const index = await this.getIndex(ctx.sourcePath);
    if (!index || this.disposed) return;
    this.headingLinks.bindReading(el, ctx, index);
    const doc = el.ownerDocument;
    const walker = doc.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    const nodes: Text[] = [];
    let node: Node | null;
    while ((node = walker.nextNode())) {
      const parent = node.parentElement;
      if (!parent || parent.closest('code, pre, mjx-container, script, style, a, button, .reflo-caption-label')) continue;
      if (node.textContent?.includes('@')) nodes.push(node as Text);
    }
    let searchFrom = 0;
    const section = ctx.getSectionInfo(el);
    if (section) {
      if (this.bookmarks.section(el, ctx.sourcePath, section)) {
        for (const [view, panel] of this.panels) {
          if (view.file?.path === ctx.sourcePath && view.getMode() === 'preview') panel.repositionBookmarks();
        }
      }
      for (let line = 0; line < section.lineStart; line++) {
        const next = index.source.indexOf('\n', searchFrom); if (next < 0) break; searchFrom = next + 1;
      }
    }
    for (const textNode of nodes) {
      const text = textNode.data;
      const fragment = createDetachedFragment(doc);
      let cursor = 0;
      for (const match of text.matchAll(REFERENCE_PATTERN)) {
        const token = parseReference(match[0]); if (!token) continue;
        const sameReference = (r: Reference) => r.key === token.key && r.definition === token.definition && r.noteName === token.noteName;
        const sourceRef = index.references.find(r => r.from >= searchFrom && sameReference(r)) ?? index.references.find(sameReference);
        if (!sourceRef) continue;
        searchFrom = sourceRef.to;
        fragment.append(doc.createTextNode(text.slice(cursor, match.index)));
        const element = createDetachedEl(doc, token.definition ? 'span' : 'button');
        element.className = token.definition ? 'reflo-caption-label' : `reflo-reference reflo-${token.kind}`;
        element.textContent = displayReference(token);
        if (token.definition) element.dataset.refloKey = token.key;
        bindPreviewSource(element, match[0], 'reference');
        if (!token.definition) {
          element.setAttribute('type', 'button');
          this.bindReference(element, sourceRef, ctx.sourcePath);
        }
        fragment.append(element); cursor = match.index + match[0].length;
      }
      if (cursor) { fragment.append(doc.createTextNode(text.slice(cursor))); textNode.replaceWith(fragment); }
    }
  }
}

function headingAt(source: string, position: number): string {
  const headings = [...source.slice(0, position).matchAll(/^ {0,3}#{1,6}\s+(.+?)\s*#*\s*$/gm)];
  return headings.at(-1)?.[1] ?? t('正文', 'Body');
}
