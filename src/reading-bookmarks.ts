import { MarkdownView, Menu, Notice, type App, type MarkdownSectionInformation } from 'obsidian';
import type { EditorView } from '@codemirror/view';
import type { ChangeDesc, Text } from '@codemirror/state';
import { makeReadingAnchor, resolveReadingAnchor, type ReadingAnchor } from './core/reading-anchor';
import { loadRecords, nextBookmarkId, serializeRecords, type BookmarkRecords } from './core/reading-bookmark-data';
import { indexField } from './editor';
import { t } from './i18n';
import type ReferenceBuoysPlugin from './main';
import { readingPosition, readingRowAnchor } from './ui/reading-position';

const key = 'reference-buoys:reading-bookmarks:v1';
type Position = ReturnType<typeof resolveReadingAnchor>;
export type ReadingMark = Position & { id: number };

// Keep progress out of data.json, which can be synced between devices.
// The vault-scoped storage API was added in 1.8.7. Older versions use a
// separate browser-local namespace, scoped by vault name.
function storage(app: App) {
  if (typeof app.loadLocalStorage === 'function' && typeof app.saveLocalStorage === 'function') {
    return { read: (): unknown => app.loadLocalStorage(key),
      write: (data: unknown) => app.saveLocalStorage(key, data) };
  }
  const legacyKey = key + ':' + app.vault.getName();
  const area = () => app.workspace.containerEl.ownerDocument.defaultView!.localStorage;
  return { read: (): unknown => JSON.parse(area().getItem(legacyKey) ?? 'null') as unknown,
    write: (data: unknown) => data === null ? area().removeItem(legacyKey) : area().setItem(legacyKey, JSON.stringify(data)) };
}

function editorPosition(cm: EditorView, clientY?: number) {
  const box = cm.scrollDOM.getBoundingClientRect();
  const x = Math.max(box.left, cm.contentDOM.getBoundingClientRect().left) + Math.min(80, box.width / 3);
  const y = clientY === undefined ? box.top + cm.scrollDOM.clientHeight / 2 : Math.max(box.top + 2, Math.min(clientY, box.bottom - 2));
  const offset = cm.posAtCoords({ x, y }) ?? cm.lineBlockAtHeight(Math.max(0, y - cm.documentTop)).from;
  const doc = cm.state.doc;
  let row = doc.lineAt(offset);
  // Prefer text on initial placement. A deliberate drop on a blank line
  // (e.g. between two display equations) should stay exactly there.
  if (clientY === undefined && !row.text.trim()) {
    for (const delta of [1, -1, 2, -2]) {
      const n = row.number + delta;
      if (n > 0 && n <= doc.lines && doc.line(n).text.trim()) { row = doc.line(n); break; }
    }
  }
  return { line: row.number - 1, ch: Math.max(0, Math.min(offset - row.from, row.length)) };
}

export class ReadingBookmarks {
  private records: BookmarkRecords = new Map();
  private readonly positions = new WeakMap<ReadingAnchor, Position>();
  private readonly sections = new WeakMap<HTMLElement, {
    path: string; start: number; end: number; rows: Map<number, { ch: number; target?: Range | Element }>;
  }>();
  private readonly device: ReturnType<typeof storage>;
  private readFailed = false;

  constructor(private host: ReferenceBuoysPlugin) {
    this.device = storage(host.app);
    try { this.records = loadRecords(this.device.read()); }
    catch { this.readFailed = true; }
    const register = (id: string, icon: string, name: string, action: (view: MarkdownView) => void, needsMark = true) => {
      host.addCommand({ id, icon, name, checkCallback: checking => {
        const view = host.app.workspace.getActiveViewOfType(MarkdownView);
        if (!view?.file || (needsMark && !this.records.has(view.file.path))) return false;
        if (!checking) action(view);
        return true;
      } });
    };
    const name = t('浮标书签', 'Buoy bookmark');
    register('save-reading-bookmark', 'bookmark-plus', name, view => this.save(view), false);
    register('resume-reading-bookmark', 'bookmark', t('回到浮标书签', 'Go to buoy bookmark'), view => this.choose(view, false));
    register('clear-reading-bookmark', 'bookmark-minus', t('移除浮标书签', 'Remove buoy bookmark'), view => this.choose(view, true));
    host.addRibbonIcon('bookmark-plus', name, () => {
      const view = host.app.workspace.getActiveViewOfType(MarkdownView);
      if (view?.file) this.save(view);
      else new Notice(t('请先打开一篇笔记。', 'Open a note first.'));
    });
  }

  private choose(view: MarkdownView, remove: boolean): void {
    const path = view.file?.path;
    const marks = this.list(view);
    const action = (id: number) => {
      if (view.file?.path !== path) return;
      if (remove) this.clear(view, id);
      else this.resume(view, id);
    };
    if (marks.length === 1) { action(marks[0].id); return; }
    const menu = new Menu();
    for (const mark of marks) {
      const expected = path && this.records.get(path)?.get(mark.id);
      const label = (mark.approximate ? '≈' : '') + (mark.line + 1);
      menu.addItem(item => item.setIcon(remove ? 'bookmark-minus' : 'bookmark')
        .setTitle(t('书签 ' + (mark.id + 1) + ' · 第 ' + label + ' 行', 'Bookmark ' + (mark.id + 1) + ' · Line ' + label))
        .onClick(() => {
          if (path && expected && this.records.get(path)?.get(mark.id) === expected) action(mark.id);
        }));
    }
    const bounds = view.contentEl.getBoundingClientRect();
    menu.showAtPosition({ x: bounds.left + 20, y: bounds.top + bounds.height / 3 });
  }

  private commit(next: BookmarkRecords): boolean {
    try {
      if (this.readFailed) throw new Error('Storage unavailable');
      this.device.write(serializeRecords(next));
    } catch {
      new Notice(t('本机存储不可用，浮标书签未更新。', 'Device storage is unavailable. The buoy bookmark was not updated.'));
      return false;
    }
    this.records = next;
    this.host.refreshPanels();
    return true;
  }

  rename(old: string, path: string): void {
    let next: BookmarkRecords | undefined;
    for (const [name, mark] of this.records) {
      if (name !== old && !name.startsWith(old + '/')) continue;
      const dest = path + name.slice(old.length);
      if (this.records.has(dest)) continue;
      next ??= new Map(this.records);
      next.delete(name); next.set(dest, mark);
    }
    if (next) this.commit(next);
  }

  invalidate(path: string): void {
    this.records.get(path)?.forEach(mark => this.positions.delete(mark));
  }

  // Keep the displayed positions in step with local edits. Only explicit
  // user actions persist a new anchor, even during a complete file sync.
  mapEdit(path: string, before: Text, after: Text, changes: ChangeDesc): void {
    this.records.get(path)?.forEach(mark => {
      const pos = this.positions.get(mark);
      if (!pos || pos.line >= before.lines) return;
      const prev = before.line(pos.line + 1);
      if (changes.touchesRange(prev.from, prev.to) === 'cover') {
        this.positions.delete(mark);
        return;
      }
      const at = changes.mapPos(prev.from + Math.min(prev.length, pos.ch), 1);
      const now = after.lineAt(at);
      this.positions.set(mark, { line: now.number - 1, ch: at - now.from,
        approximate: pos.approximate || now.text !== prev.text });
    });
  }

  list(view: MarkdownView): ReadingMark[] {
    const marks = view.file && this.records.get(view.file.path);
    if (!marks) return [];
    let source: string | undefined;
    const result: ReadingMark[] = [];
    for (const [id, mark] of marks) {
      let pos = this.positions.get(mark);
      if (!pos) {
        source ??= this.source(view);
        if (source) {
          pos = resolveReadingAnchor(source, mark);
          this.positions.set(mark, pos);
        } else pos = { line: mark.line, ch: mark.ch, approximate: false };
      }
      result.push({ id, ...pos });
    }
    return result;
  }

  private source(view: MarkdownView): string | undefined {
    if (view.getMode() === 'source') {
      const cm = this.host.cmForView(view);
      if (cm) return cm.state.field(indexField, false)?.source ?? cm.state.doc.toString();
    }
    return view.getViewData?.() ?? view.editor?.getValue();
  }

  // Reading view does not have a CodeMirror viewport. Use the host's source
  // line range for each rendered block, without retaining detached elements.
  section(el: HTMLElement, path: string, info: MarkdownSectionInformation): boolean {
    this.sections.set(el, { path, start: info.lineStart, end: info.lineEnd ?? info.lineStart, rows: new Map() });
    return this.records.has(path);
  }

  private readingAt(view: MarkdownView, source: string, clientY?: number) {
    const viewport = view.contentEl.querySelector<HTMLElement>('.markdown-preview-view');
    if (viewport) {
      const box = viewport.getBoundingClientRect(), y = clientY ?? box.top + box.height / 2;
      for (const dy of [0, 14, -14, 32, -32]) {
        for (const node of viewport.ownerDocument.elementsFromPoint(box.left + box.width / 2, y + dy)) {
          if (!node.instanceOf(HTMLElement) || !viewport.contains(node)) continue;
          const block = this.sections.get(node);
          if (!block || block.path !== view.file?.path) continue;
          const lines = source.split(/\r\n?|\n/).slice(block.start, block.end + 1);
          const fragment = readingPosition(node, lines.join('\n'), y);
          if (!fragment) return { line: block.start, ch: 0 };
          let ch = fragment.from, line = 0;
          while (line + 1 < lines.length && ch > lines[line].length) ch -= lines[line++].length + 1;
          return { line: block.start + line, ch };
        }
      }
    }
    if (clientY !== undefined) return;
    const scroll = view.currentMode?.getScroll();
    return Number.isFinite(scroll) ? { line: Math.floor(scroll), ch: 0 } : undefined;
  }

  // Reading view virtualizes its sections. Only inspect the current pane's
  // rendered blocks. Detached sections are held weakly and can be collected.
  readingRows(view: MarkdownView, viewport: HTMLElement, marks: ReadingMark[]): number[] {
    const blocks = [...viewport.querySelectorAll<HTMLElement>(':scope > *, .markdown-preview-sizer > *')].flatMap(el => {
      const info = this.sections.get(el);
      return info && info.path === view.file?.path ? [{ el, ...info }] : [];
    });
    const first = blocks[0]?.start ?? view.currentMode?.getScroll() ?? 0;
    let lines: string[] | undefined;
    return marks.map(mark => {
      const block = blocks.find(b => b.start <= mark.line && b.end >= mark.line);
      if (!block) return mark.line < first ? -Infinity : Infinity;
      const rect = block.el.getBoundingClientRect();
      if (rect.height > 36) {
        let cached = block.rows.get(mark.line);
        if (cached?.ch !== mark.ch) {
          lines ??= this.source(view)?.split(/\r\n?|\n/);
          if (lines) {
            const text = lines.slice(block.start, block.end + 1);
            let offset = mark.ch;
            for (let i = 0; i < mark.line - block.start; i++) offset += (text[i]?.length ?? 0) + 1;
            cached = { ch: mark.ch, target: readingRowAnchor(block.el, text.join('\n'), offset) };
            block.rows.set(mark.line, cached);
          }
        }
        const row = cached?.target?.getBoundingClientRect();
        if (row?.height) return (row.top + row.bottom) / 2;
      }
      return (rect.top + rect.bottom) / 2;
    });
  }

  save(view: MarkdownView, id?: number, clientY?: number): void {
    const path = view.file?.path, source = this.source(view);
    const cm = view.getMode() === 'source' && this.host.cmForView(view);
    if (!path || source === undefined) return;
    const marks = new Map(this.records.get(path));
    if (id !== undefined && !marks.has(id)) return;
    const pos = cm ? editorPosition(cm, clientY) : this.readingAt(view, source, clientY);
    if (!pos || !source.trim()) {
      new Notice(t('当前没有可标记的正文。', 'There is no passage to bookmark here.'));
      return;
    }
    const mark = makeReadingAnchor(source, pos.line, pos.ch);
    this.positions.set(mark, { line: mark.line, ch: mark.ch, approximate: false });
    marks.set(id ?? nextBookmarkId(marks), mark);
    if (!this.commit(new Map(this.records).set(path, marks))) return;
    if (!this.host.settings.showReadingBookmark) {
      new Notice(t('已记到第 ' + (mark.line + 1) + ' 行。书签显示已关闭。', 'Saved line ' + (mark.line + 1) + '. Bookmarks are hidden.'));
    }
  }

  resume(view: MarkdownView, id: number): void {
    const mark = view.file && this.records.get(view.file.path)?.get(id);
    if (!mark) return;
    const source = this.source(view);
    if (source === undefined || !source.trim()) {
      new Notice(t('正文暂时为空，已保留浮标书签。', 'The note is empty. Your bookmark is still saved.'));
      return;
    }
    const pos = resolveReadingAnchor(source, mark);
    this.positions.set(mark, pos);
    this.host.previews.closeTransient();
    const cm = view.getMode() === 'source' && this.host.cmForView(view);
    if (cm) {
      const row = cm.state.doc.line(Math.min(cm.state.doc.lines, pos.line + 1));
      const offset = row.from + Math.min(pos.ch, row.length);
      // No focus, selection or text change. In particular do not summon the
      // mobile keyboard or unrender a display equation at the destination.
      this.host.scrollToBookmark(cm, offset, row);
    } else view.setEphemeralState({ line: pos.line });
    this.host.refreshPanels();
    if (pos.approximate) new Notice(t('原文有变化，已定位到第 ' + (pos.line + 1) + ' 行附近。',
      'The passage changed. Resumed near line ' + (pos.line + 1) + '.'));
  }

  clear(view: MarkdownView, id: number): void {
    const path = view.file?.path;
    if (!path) return;
    const marks = new Map(this.records.get(path));
    if (!marks.delete(id)) return;
    const next = new Map(this.records);
    if (marks.size) next.set(path, marks);
    else next.delete(path);
    this.commit(next);
  }
}
