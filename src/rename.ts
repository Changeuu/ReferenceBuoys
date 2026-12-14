import { Transaction } from '@codemirror/state';
import { EditorView, type ViewUpdate } from '@codemirror/view';
import { isolateHistory } from '@codemirror/commands';
import { MarkdownView, Modal, Notice, TFile, editorInfoField, finishRenderMath, renderMath } from 'obsidian';
import type ReferenceBuoysPlugin from './main';
import { indexField } from './editor';
import { canSync, editedTarget, labelRange, occurrences, planRevisions, revise, type Rename, type Revision } from './core/rename';
import type { NavigationTarget } from './core/headings';
import { displayName, type DocumentIndex, type Span } from './core/model';
import { t } from './i18n';

interface Draft {
  path: string;
  before: DocumentIndex;
  old?: NavigationTarget;
  span: Span;
  timer?: { win: Window; id: number };
}
interface PendingFile { file: TFile; path: string; index: DocumentIndex; edits: Revision[] }

const pathOf = (view: EditorView) => view.state.field(editorInfoField, false)?.file?.path;
const editable = (view: EditorView) => !view.state.readOnly && view.state.facet(EditorView.editable);
const inName = (view: EditorView, span: Span) =>
  view.hasFocus && view.state.selection.main.head >= span.from && view.state.selection.main.head <= span.to;
const changed = () => t('笔记已变化，本次未同步。', 'The note changed. No references were updated.');

/** Coalesce typing into one edit session. An empty intermediate name is allowed;
 * a moved, replaced or split definition is not treated as a rename. */
export class RenameMonitor {
  private drafts = new Map<EditorView, Draft>();
  // A conflicting intermediate name must never become the source of the next
  // update. Retain the pre-conflict snapshot only for the very next edit of
  // that same name, with no intervening text changes.
  private conflicts = new Map<EditorView, { draft: Draft; after: DocumentIndex }>();
  private checking?: { view: EditorView };
  private banner?: { view: EditorView; el: HTMLElement };
  private modal?: RenameDialog;
  private stopped = false;
  constructor(private host: ReferenceBuoysPlugin) {}

  update(update: ViewUpdate): void {
    if (this.stopped || !(update.docChanged || update.selectionSet || update.focusChanged)) return;
    const { view, state, startState, changes } = update;
    const path = pathOf(view);
    let draft = this.drafts.get(view);
    if (!path || !editable(view) || state.selection.ranges.length !== 1 || draft && draft.path !== path) {
      this.forget(view); return;
    }
    if (update.docChanged) {
      if (this.checking?.view === view) this.checking = undefined;
      if (this.banner?.view === view) this.dismiss();
      if (!view.hasFocus || update.transactions.some(tr => tr.isUserEvent('undo') || tr.isUserEvent('redo')
        || tr.isUserEvent('input.reflo-sync') || tr.annotation(Transaction.remote))) {
        this.forget(view); return;
      }
      const ranges: { old: Span; next: Span }[] = [];
      changes.iterChangedRanges((a, b, c, d) => ranges.push({ old: { from: a, to: b }, next: { from: c, to: d } }));
      if (ranges.length !== 1) { this.forget(view); return; }
      const { old, next } = ranges[0];
      const before = startState.field(indexField), after = state.field(indexField);
      const conflict = this.conflicts.get(view);
      this.conflicts.delete(view);
      if (!draft && conflict?.after === before && conflict.draft.path === path
        && old.from >= conflict.draft.span.from && old.to <= conflict.draft.span.to) {
        draft = conflict.draft;
        this.drafts.set(view, draft);
      }
      if (old.from === 0 && old.to === before.source.length && before.source.length > 0
        || before.source.slice(old.from, old.to).includes('\n')) {
        this.forget(view); return;
      }
      if (draft && (old.from < draft.span.from || old.to > draft.span.to)) {
        // Continue typing elsewhere before the timer fires. Keep tracking the
        // original label through ordinary edits, but never infer an overlapping edit.
        if (old.from < draft.span.to && old.to > draft.span.from) { this.forget(view); return; }
        if (editedTarget(before, old) || editedTarget(after, next)) { this.forget(view); draft = undefined; }
      }
      if (draft) {
        const from = changes.mapPos(draft.span.from, -1), to = changes.mapPos(draft.span.to, 1);
        draft.span = { from, to: Math.min(to, state.doc.lineAt(from).to) };
      } else {
        const original = editedTarget(before, old);
        const target = editedTarget(after, next) ?? insertedDuplicate(after, next);
        const previous = original && labelRange(before, original);
        const span = previous
          ? { from: changes.mapPos(previous.from, -1), to: changes.mapPos(previous.to, 1) }
          : target && labelRange(after, target);
        if (!span) return;
        span.to = Math.min(span.to, state.doc.lineAt(span.from).to);
        draft = { before, old: original, span, path };
        this.drafts.set(view, draft);
      }
    }
    if (!draft) return;
    if (inName(view, draft.span)) {
      this.cancelTimer(draft); return;
    }
    this.settle(view, draft);
  }

  private settle(view: EditorView, draft: Draft): void {
    if (draft.timer !== undefined) return;
    const win = view.dom.ownerDocument.defaultView;
    if (!win) return;
    const id = win.setTimeout(() => {
      draft.timer = undefined;
      if (this.stopped || this.drafts.get(view) !== draft || !view.dom.isConnected || pathOf(view) !== draft.path) return;
      if (inName(view, draft.span)) return;
      if (view.composing) { this.settle(view, draft); return; }
      this.drafts.delete(view);
      const after = view.state.field(indexField);
      const next = editedTarget(after, draft.span);
      if (!next || draft.old?.key === next.key) return;
      const current = labelRange(after, next);
      if (!current || current.from !== draft.span.from || current.to !== draft.span.to) return;
      const matches = occurrences(after, next);
      if (matches.length > 1) {
        this.conflicts.set(view, { draft, after });
        const compare = () => this.notify(view,
          t('本篇已有', 'Already used in this note:') + ' ' + displayName(next),
          t('比较位置', 'Compare'),
          () => this.open(new CollisionDialog(this.host, matches)));
        if (next.kind !== 'heading') { compare(); return; }
        // Duplicate headings are common in notes. Offer comparison only when
        // the renamed section actually had links, even if it cannot be synced.
        const old = draft.old;
        if (old?.kind !== 'heading') return;
        const affected = (path: string, source: DocumentIndex) => source.headingLinks.some(ref => {
          if (!ref.label.split('#').some(part => part.trim() === old.label)
            || this.host.headingPath(ref.linkpath, path) !== draft.path) return false;
          const target = this.host.navigationTargets(draft.before, ref.key)[0];
          return target && target.from >= old.from && target.from < old.to;
        });
        if (affected(draft.path, after)) compare();
        else void this.checkHeadings(view, draft, after, this.headingCandidates(draft.path, old.label), affected, compare);
        return;
      }
      if (!draft.old) return;
      const plan: Rename = { path: draft.path, before: draft.before, after, old: draft.old, next };
      if (!canSync(plan)) return;
      const local = planRevisions(plan, plan.path, after, this.host);
      const heading = plan.old.kind === 'heading';
      const paths = heading ? this.headingCandidates(plan.path, plan.old.label)
        : this.host.siblingMarkdownPaths(plan.path).filter(p => p !== plan.path);
      if (!local.length && !paths.length) return;
      const summary = local.length ? t('本篇', 'This note') + ' ' + local.length
        : heading ? t('有跨篇引用', 'Referenced in another note') : t('检查跨篇引用', 'Check other notes');
      const review = () => this.notify(view, displayName(plan.old) + ' → ' + displayName(next) + ' · ' + summary,
        t('查看修改', 'Review'), () => this.open(new ReviewDialog(this.host, view, plan, local, paths)));
      if (!heading || local.length) review();
      else void this.checkHeadings(view, draft, after, paths,
        (path, source) => planRevisions(plan, path, source, this.host).length > 0, review);
    }, 340);
    draft.timer = { win, id };
  }

  private headingCandidates(target: string, label: string): string[] {
    // File-level backlinks may point to another section. Prefer live editors,
    // then use cached link text to avoid reading unrelated closed notes.
    const { metadataCache, workspace, vault } = this.host.app;
    const paths = new Set<string>();
    for (const leaf of workspace.getLeavesOfType('markdown')) {
      if (leaf.view instanceof MarkdownView && leaf.view.file) paths.add(leaf.view.file.path);
    }
    for (const [path, links] of Object.entries(metadataCache.resolvedLinks ?? {})) {
      if (!links[target] || path === target || paths.has(path)) continue;
      const file = vault.getAbstractFileByPath(path);
      if (!(file instanceof TFile) || file.extension !== 'md') continue;
      const cached = metadataCache.getFileCache?.(file);
      if (!cached || cached.links?.some(link => link.link.includes('#') && link.link.includes(label))) paths.add(path);
    }
    paths.delete(target);
    return [...paths];
  }

  private async checkHeadings(view: EditorView, draft: Draft, after: DocumentIndex, paths: string[],
    affected: (path: string, source: DocumentIndex) => boolean, show: () => void): Promise<void> {
    const check = this.checking = { view };
    try {
      for (const path of paths) {
        const index = await this.host.getIndex(path, false).catch(() => undefined);
        if (this.checking !== check || this.stopped || !view.dom.isConnected || pathOf(view) !== draft.path
          || view.state.field(indexField, false) !== after || view.composing || inName(view, draft.span)) return;
        // A single verified match is enough to offer review. The dialog
        // rechecks all candidates against their current contents before edits.
        if (index && affected(path, index)) { show(); return; }
      }
    } finally {
      if (this.checking === check) this.checking = undefined;
    }
  }

  private notify(view: EditorView, message: string, label: string, action: () => void): void {
    this.checking = undefined;
    this.dismiss();
    const el = view.dom.createDiv({ cls: 'reflo-rename-notice', attr: { role: 'status' } });
    this.banner = { view, el };
    el.createSpan({ text: message });
    const review = el.createEl('button', { type: 'button', cls: 'mod-cta', text: label });
    review.addEventListener('click', () => { this.dismiss(); action(); });
    const ignore = el.createEl('button', { type: 'button', text: t('忽略', 'Dismiss') });
    ignore.addEventListener('click', () => this.dismiss());
  }

  private open(modal: RenameDialog): void {
    this.modal?.close(); this.modal = modal;
    modal.release = () => { if (this.modal === modal) this.modal = undefined; };
    modal.open();
  }
  private dismiss(): void { this.banner?.el.remove(); this.banner = undefined; }
  private cancelTimer(draft: Draft): void {
    if (draft.timer) draft.timer.win.clearTimeout(draft.timer.id);
    draft.timer = undefined;
  }
  forget(view: EditorView): void {
    if (this.checking?.view === view) this.checking = undefined;
    const draft = this.drafts.get(view);
    if (draft) this.cancelTimer(draft);
    this.drafts.delete(view);
    this.conflicts.delete(view);
    if (this.banner?.view === view) this.dismiss();
  }
  destroy(): void {
    this.stopped = true;
    this.conflicts.clear();
    for (const view of this.drafts.keys()) this.forget(view);
    this.dismiss(); this.modal?.close(); this.modal = undefined;
  }
}

function insertedDuplicate(after: DocumentIndex, inserted: Span): NavigationTarget | undefined {
  if (inserted.to - inserted.from < 3) return;
  // A complete tag or caption marker can be inserted by a macro in one transaction.
  const candidates = after.targets.filter(item => {
    if (item.to <= inserted.from || item.from >= inserted.to) return false;
    const range = labelRange(after, item);
    return range && range.from >= inserted.from && range.to <= inserted.to && occurrences(after, item).length > 1;
  });
  return candidates.length === 1 ? candidates[0] : undefined;
}

class RenameDialog extends Modal {
  release?: () => void;
  onClose(): void { this.contentEl.empty(); this.release?.(); }
}

class CollisionDialog extends RenameDialog {
  constructor(host: ReferenceBuoysPlugin, private matches: NavigationTarget[]) { super(host.app); }
  onOpen(): void {
    this.titleEl.setText(t('重复的编号或标题', 'Duplicate label or heading'));
    this.contentEl.createEl('p', { text: t('请先核对原文。现有引用保持原样。', 'Check the sources before renaming. Existing references are unchanged.') });
    for (const item of this.matches) {
      const row = this.contentEl.createDiv({ cls: 'reflo-rename-compare' });
      row.createEl('strong', { text: t('行', 'Line') + ' ' + (item.line + 1) + ' · ' + item.heading });
      try {
        if (item.math) row.appendChild(renderMath(item.math, true));
        else row.createEl('p', { text: item.markdown.slice(0, 220) });
      } catch { row.createEl('pre', { text: item.markdown }); }
    }
    void finishRenderMath();
  }
}

class ReviewDialog extends RenameDialog {
  private closed = false;
  private rows: { file: PendingFile; edit: Revision; box: HTMLInputElement }[] = [];
  private skipped = 0;
  constructor(private host: ReferenceBuoysPlugin, private view: EditorView, private plan: Rename,
    private local: Revision[], private paths: string[]) { super(host.app); }

  onOpen(): void {
    const { old, next } = this.plan;
    this.titleEl.setText(displayName(old) + ' → ' + displayName(next));
    const result = this.contentEl.createDiv({ cls: 'reflo-rename-summary', attr: { role: 'status' } });
    const list = this.contentEl.createDiv({ cls: 'reflo-rename-list' });
    const actions = this.contentEl.createDiv({ cls: 'reflo-rename-actions' });
    const cancel = actions.createEl('button', { type: 'button', text: t('取消', 'Cancel') });
    cancel.addEventListener('click', () => this.close());
    const apply = actions.createEl('button', { type: 'button', cls: 'mod-cta', text: t('同步选中项', 'Update selected') });
    apply.disabled = true;
    result.textContent = t('正在核对引用…', 'Checking references…');
    void this.collect(list).then(() => {
      if (this.closed) return;
      const refresh = () => {
        const selected = this.rows.filter(r => r.box.checked).length;
        const skipped = this.skipped ? t(' · 未检查 ', ' · Unchecked files ') + this.skipped : '';
        result.textContent = !this.current() ? changed() : (this.rows.length ?
          t('已选 ', 'Selected ') + selected + ' / ' + this.rows.length : t('未找到可安全同步的引用。', 'No references could be updated safely.')) + skipped;
        apply.disabled = !this.current() || !selected;
      };
      list.addEventListener('change', refresh); refresh();
      apply.addEventListener('click', () => {
        apply.disabled = true; cancel.disabled = true;
        list.removeEventListener('change', refresh);
        for (const row of this.rows) row.box.disabled = true;
        void this.commit();
      }, { once: true });
    }).catch(() => { result.textContent = t('无法核对引用，未修改笔记。', 'Could not verify the references. No changes made.'); });
  }

  private current(): boolean {
    return !this.closed && this.view.dom.isConnected && pathOf(this.view) === this.plan.path
      && this.view.state.field(indexField, false) === this.plan.after;
  }
  private add(list: HTMLElement, item: PendingFile): void {
    if (!item.edits.length) return;
    list.createEl('h4', { text: item.path });
    for (const edit of item.edits) {
      const label = list.createEl('label');
      const box = label.createEl('input', { type: 'checkbox' }); box.checked = true;
      const pair = label.createDiv();
      pair.createEl('del', { text: edit.original });
      pair.createEl('ins', { text: edit.replacement });
      this.rows.push({ box, file: item, edit });
    }
  }
  private async collect(list: HTMLElement): Promise<void> {
    const { path, after } = this.plan;
    const origin = this.app.vault.getAbstractFileByPath(path);
    if (!(origin instanceof TFile)) return;
    this.add(list, { file: origin, path, index: after, edits: this.local });
    // Reading sibling files is deferred until review. Do not retain the whole folder in the host cache.
    for (const other of this.paths) {
      if (!this.current()) return;
      const file = this.app.vault.getAbstractFileByPath(other);
      if (!(file instanceof TFile)) { this.skipped++; continue; }
      try {
        const index = await this.host.getIndex(other, false);
        if (!index) { this.skipped++; continue; }
        if (!this.current()) return;
        this.add(list, { file, path: other, index, edits: planRevisions(this.plan, other, index, this.host) });
      } catch { this.skipped++; }
    }
  }

  private openEditors(path: string): EditorView[] {
    const result: EditorView[] = [];
    for (const leaf of this.app.workspace.getLeavesOfType('markdown')) {
      if (!(leaf.view instanceof MarkdownView) || leaf.view.file?.path !== path || leaf.view.getMode() !== 'source') continue;
      const cm = this.host.cmForView(leaf.view);
      if (!cm || !editable(cm) || pathOf(cm) !== path || cm.composing) throw new Error('Editor unavailable');
      result.push(cm);
    }
    return result;
  }

  private validate(item: PendingFile, edits: Revision[]): void {
    if (!this.current() || item.path !== item.file.path || this.app.vault.getAbstractFileByPath(item.path) !== item.file) throw new Error('Stale note');
    const fresh = planRevisions(this.plan, item.path, item.index, this.host);
    if (edits.some(edit => !fresh.some(r => r.from === edit.from && r.original === edit.original && r.replacement === edit.replacement))) {
      throw new Error('The destination changed');
    }
  }

  private async write(item: PendingFile, edits: Revision[]): Promise<void> {
    this.validate(item, edits);
    const editors = this.openEditors(item.path), original = item.index.source;
    if (editors.length) {
      if (editors.some(cm => cm.state.field(indexField).source !== original)) throw new Error('Stale editor');
      editors[0].dispatch({ changes: edits.map(({ from, to, replacement }) => ({ from, to, insert: replacement })),
        annotations: isolateHistory.of('full'), userEvent: 'input.reflo-sync' });
    } else {
      if (item.path === this.plan.path) throw new Error('Target editor closed');
      await this.app.vault.process(item.file, source => {
        this.validate(item, edits);
        if (source !== original || this.openEditors(item.path).length) throw new Error('Stale file');
        return revise(source, edits);
      });
    }
  }

  private async commit(): Promise<void> {
    if (!this.current()) { new Notice(changed()); this.close(); return; }
    const grouped = new Map<PendingFile, Revision[]>();
    for (const { box, file, edit } of this.rows) if (box.checked) {
      if (!grouped.has(file)) grouped.set(file, []);
      grouped.get(file)!.push(edit);
    }
    // Apply the originating editor last so it acts as a stable guard for every other update.
    let saved = 0;
    const skipped: string[] = [];
    for (const [file, edits] of [...grouped].reverse()) {
      if (this.closed) break;
      try { await this.write(file, edits); saved += edits.length; }
      catch { skipped.push(file.path); }
    }
    if (this.closed) return;
    this.close();
    new Notice(t('已同步 ', 'Updated references: ') + saved + (skipped.length ?
      t(' · 文件已变化或不可编辑，跳过 ', ' · Changed or unavailable, skipped ') + skipped.join(', ') : ''));
  }

  onClose(): void { this.closed = true; this.rows.length = 0; super.onClose(); }
}
