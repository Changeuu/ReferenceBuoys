import { ItemView, TFile, TFolder, resolveSubpath, type WorkspaceLeaf, type ViewStateResult, Notice } from 'obsidian';
import type ReferenceBuoysPlugin from '../main';
import {
  buildGraph,
  graphDestination,
  summarizeGraphFile,
  type Graph,
  type GraphFile,
  type GraphNode,
  type GraphProblem
} from '../core/graph';
import { cleanGraphFolders, inGraphFolders, renamedGraphFolders } from '../core/graph-scope';
import { GraphCanvas, enabled } from './graph-canvas';
import { iconButton } from './dom';
import { t } from '../i18n';

const SIDE = 'reference-buoys-graph',
  FULL = 'reference-buoys-map';
const name = () => t('引用图谱', 'Reference graph');
const title = (full: boolean) =>
  full
    ? t('在新标签页打开引用图谱', 'Open reference graph in new tab')
    : t('打开引用图谱侧栏', 'Open reference graph in sidebar');

export class GraphWorkspace {
  private views = new Set<GraphView>();
  private last?: string;
  constructor(readonly host: ReferenceBuoysPlugin) {}
  install(): void {
    const p = this.host,
      w = p.app.workspace;
    this.last = w.getActiveFile()?.path;
    for (const full of [false, true]) {
      p.registerView(full ? FULL : SIDE, (leaf) => new GraphView(leaf, this, full));
      p.addCommand({
        id: full ? 'open-reference-graph-tab' : 'open-reference-graph',
        name: title(full),
        callback: () => void this.open(full)
      });
    }
    p.addRibbonIcon('network', name(), () => void this.open(false));
    p.registerEvent(
      w.on('file-open', (file) => {
        if (file?.extension !== 'md') return;
        this.last = file.path;
        for (const view of this.views) if (!view.full || !view.root) view.follow(this.last);
      })
    );
    p.registerEvent(
      p.app.vault.on('modify', (file) => {
        if (file instanceof TFile) this.changed(file.path);
      })
    );
    p.registerEvent(
      p.app.vault.on('create', (file) => {
        if (file instanceof TFile && file.extension === 'md') this.changed();
      })
    );
    p.registerEvent(p.app.vault.on('delete', () => this.changed()));
    p.registerEvent(
      p.app.vault.on('rename', (file, old) => {
        const moved = (path: string) => path === old || path.startsWith(old + '/') ? file.path + path.slice(old.length) : path;
        if (this.last) this.last = moved(this.last);
        for (const v of this.views) if (v.root) v.follow(moved(v.root));
        const { graphFolders, graphSubfolders } = this.host.settings;
        if (file instanceof TFolder && graphFolders.some(path => moved(path) !== path)) {
          this.setScope(renamedGraphFolders(graphFolders, old, file.path), graphSubfolders);
        } else this.changed();
      })
    );
    p.registerEvent(
      w.on('css-change', () => {
        for (const v of this.views) v.redraw();
      })
    );
    p.registerEvent(
      w.on('layout-change', () => {
        for (const v of this.views) v.resume();
      })
    );
  }
  async open(full: boolean, path = this.host.app.workspace.getActiveFile()?.path ?? this.last): Promise<void> {
    if (!path?.endsWith('.md') && !this.host.settings.graphFolders.length) {
      new Notice(t('请先打开一篇笔记。', 'Open a note first.'));
      return;
    }
    const ws = this.host.app.workspace,
      type = full ? FULL : SIDE;
    const leaf = ws.getLeavesOfType(type)[0] ?? (full ? ws.getLeaf('tab') : ws.getRightLeaf(true));
    if (!leaf) return;
    await leaf.setViewState({ type, active: true, state: { path } });
    await ws.revealLeaf(leaf);
    if (path && leaf.view instanceof GraphView) leaf.view.follow(path);
  }
  setScope(paths: string[], recursive: boolean, source?: GraphView): void {
    const settings = this.host.settings;
    const changed = settings.graphSubfolders !== recursive || JSON.stringify(paths) !== JSON.stringify(settings.graphFolders);
    settings.graphFolders = paths;
    settings.graphSubfolders = recursive;
    for (const v of this.views) if (changed || v === source) v.resetScope();
    if (changed) void this.host.saveSettings().catch(() =>
      new Notice(t('图谱范围未能保存，本次仍可使用。', 'Could not save the scope. It will apply for this session.')));
  }
  add(v: GraphView): void {
    this.views.add(v);
    if (!v.root && this.last) v.follow(this.last);
  }
  remove(v: GraphView): void {
    this.views.delete(v);
  }
  changed(path?: string): void {
    for (const v of this.views) v.changed(path);
  }
  destroy(): void {
    for (const v of this.views) v.dispose();
    this.views.clear();
  }
}

function sectionOffset(file: GraphFile, key: string): number | undefined {
  const resolved = resolveSubpath(
    {
      headings: file.headings.map((h) => {
        const point = { line: h.line, col: 0, offset: h.from };
        return { heading: h.label, level: h.level ?? 1, position: { start: point, end: point } };
      })
    },
    '#' + key.slice(key.indexOf('\u0000') + 1)
  );
  return resolved?.type === 'heading' ? resolved.current.position.start.offset : undefined;
}
const labelFor = (kind: GraphProblem) =>
  ({
    missing: t('找不到目标', 'Missing target'),
    ambiguous: t('指向不唯一', 'Ambiguous reference'),
    duplicate: t('编号重复', 'Duplicate label'),
    invalid: t('编号未绑定内容', 'Unattached label')
  })[kind];

export class GraphView extends ItemView {
  root?: string;
  private folder: boolean;
  private host: ReferenceBuoysPlugin;
  private plot?: GraphCanvas;
  private graph?: Graph;
  private files = new Map<string, GraphFile | undefined>();
  private previous?: string;
  private query!: HTMLInputElement;
  private detail!: HTMLElement;
  private status!: HTMLElement;
  private issueButton!: HTMLButtonElement;
  private scopeButton!: HTMLButtonElement;
  private choosing = false;
  private pending?: number;
  private epoch = 0;
  private dirty = false;
  private observer?: ResizeObserver;
  private opened = false;
  private rootEl!: HTMLElement;
  constructor(
    leaf: WorkspaceLeaf,
    private manager: GraphWorkspace,
    readonly full: boolean
  ) {
    super(leaf);
    this.host = manager.host;
    this.folder = full;
    this.icon = 'network';
  }
  getViewType() {
    return this.full ? FULL : SIDE;
  }
  getDisplayText() {
    return name();
  }
  getState() {
    return { path: this.root ?? '' };
  }
  async setState(state: Record<string, unknown>, result: ViewStateResult): Promise<void> {
    if (typeof state.path === 'string' && state.path) this.follow(state.path);
    await super.setState(state, result);
  }
  async onOpen(): Promise<void> {
    this.opened = true;
    this.contentEl.empty();
    this.rootEl = this.contentEl.createDiv({ cls: 'reflo-graph' });
    const box = this.rootEl;
    const canvas = box.createEl('canvas', { attr: { 'aria-label': name(), tabindex: '0' } });
    const bar = box.createDiv({ cls: 'reflo-graph-toolbar' });
    this.query = bar.createEl('input', {
      type: 'search',
      attr: {
        placeholder: t('笔记、标题或编号', 'Notes, headings, labels'),
        'aria-label': t('查找节点', 'Find a node')
      }
    });
    this.query.addEventListener('input', () => this.search());
    this.query.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') this.detail.querySelector<HTMLButtonElement>('button.reflo-graph-row')?.click();
    });
    this.scopeButton = iconButton(bar, 'folder', t('图谱范围', 'Graph scope'), () => this.showScope());
    this.updateScope();
    this.issueButton = iconButton(bar, 'circle-alert', t('待核对', 'Review references'), () => this.problems());
    iconButton(bar, 'sliders-horizontal', t('图谱显示', 'Display options'), () => this.options());
    if (!this.full) iconButton(bar, 'expand', title(true), () => void this.manager.open(true, this.root));
    iconButton(bar, 'x', t('关闭图谱', 'Close graph'), () => this.leaf.detach()).addClass('reflo-close-graph');
    const bottom = box.createDiv({ cls: 'reflo-graph-bottom' });
    this.status = bottom.createSpan({ cls: 'reflo-graph-status' });
    iconButton(bottom, 'minus', t('缩小', 'Zoom out'), () => this.plot?.zoom(0.78));
    const scale = bottom.createSpan();
    iconButton(bottom, 'plus', t('放大', 'Zoom in'), () => this.plot?.zoom(1.28));
    iconButton(bottom, 'scan', t('查看全图', 'Fit graph'), () => this.plot?.focus());
    iconButton(bottom, 'refresh-cw', t('重新检查', 'Refresh'), () => this.changed());
    const tooltip = box.createDiv({ cls: 'reflo-graph-tooltip' });
    tooltip.hidden = true;
    this.detail = box.createDiv({ cls: 'reflo-graph-detail' });
    this.detail.hidden = true;
    box.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        if (this.detail.hidden) this.plot?.focus();
        else this.clearPanel();
        e.stopPropagation();
      }
    });
    this.plot = new GraphCanvas(canvas, tooltip, scale, (node, i) => {
      if (i !== undefined) this.problems(i);
      else if (node) this.showNode(node);
      else this.clearPanel();
    });
    this.observer = new ResizeObserver(() => this.resume());
    this.observer.observe(box);
    this.manager.add(this);
    this.changed();
  }
  private updateScope() {
    const count = this.host.settings.graphFolders.length;
    this.scopeButton.toggleClass('is-enabled', !!count || this.folder);
    this.scopeButton.setAttribute('aria-expanded', String(this.choosing));
    this.scopeButton.title = count
      ? t('图谱范围 · ' + count + ' 个文件夹', 'Graph scope · ' + count + ' folders')
      : this.folder ? t('图谱范围 · 同文件夹', 'Graph scope · Same folder') : t('图谱范围 · 本篇', 'Graph scope · Current note');
  }

  resetScope(): void {
    if (!this.opened) return;
    this.clearPanel();
    this.updateScope();
    this.graph = undefined;
    this.previous = undefined;
    this.plot?.clear();
    this.status.textContent = t('正在读取…', 'Loading…');
    this.changed();
  }

  private showScope(): void {
    if (this.choosing) { this.clearPanel(); return; }
    this.query.value = '';
    this.panel(t('图谱范围', 'Graph scope'));
    this.choosing = true;
    this.updateScope();
    const panel = this.detail;
    panel.addClass('reflo-graph-scope');
    const { graphFolders, graphSubfolders } = this.host.settings;
    const selected = new Set(graphFolders);
    const quick = panel.createDiv({ cls: 'reflo-scope-quick' });
    for (const same of [false, true]) {
      const text = same ? t('同文件夹', 'Same folder') : t('本篇', 'Current note');
      const btn = quick.createEl('button', { type: 'button', text,
        attr: { 'aria-pressed': String(!selected.size && this.folder === same) } });
      btn.addEventListener('click', () => {
        this.folder = same;
        this.manager.setScope([], graphSubfolders, this);
      });
    }
    const label = panel.createDiv({ cls: 'reflo-scope-label' });
    label.createEl('strong', { text: t('只看指定文件夹', 'Selected folders only') });
    const count = label.createSpan();
    const search = panel.createEl('input', { type: 'search', cls: 'reflo-scope-search',
      attr: { placeholder: t('搜索文件夹', 'Search folders'), 'aria-label': t('搜索文件夹', 'Search folders') } });
    const list = panel.createDiv({ cls: 'reflo-scope-list' });
    const footer = panel.createDiv({ cls: 'reflo-scope-footer' });
    const child = footer.createEl('label');
    const nested = child.createEl('input', { type: 'checkbox' });
    nested.checked = graphSubfolders;
    child.createSpan({ text: t('包含子文件夹', 'Include subfolders') });
    const apply = footer.createEl('button', { type: 'button', cls: 'mod-cta', text: t('应用', 'Apply') });
    const update = () => {
      const quickButtons = quick.querySelectorAll('button');
      quickButtons.forEach((btn, i) => btn.setAttribute('aria-pressed', String(!selected.size && Number(this.folder) === i)));
      count.textContent = t('已选 ' + selected.size, selected.size + ' selected');
      apply.disabled = selected.size === 0;
    };
    const folders = new Set(this.app.vault.getAllFolders(false).map(f => f.path));
    // Keep unavailable paths visible. A transient sync deletion must never
    // silently widen the scope or render a saved selection impossible to edit.
    const paths = [...new Set([...selected, ...Array.from(folders).sort((a,b) => a.localeCompare(b))])];
    const render = () => {
      list.empty();
      const query = search.value.trim().toLowerCase();
      const results = paths.filter(path => path.toLowerCase().includes(query));
      if (!results.length) list.createEl('p', { text: t('没有匹配的文件夹', 'No matching folders') });
      let offset = 0;
      const more = () => {
        for (const path of results.slice(offset, offset + 80)) {
          const row = list.createEl('label');
          const check = row.createEl('input', { type: 'checkbox', attr: { 'aria-label': path } });
          check.checked = selected.has(path);
          row.createSpan({ text: path });
          if (!folders.has(path)) row.createEl('small', { text: t('未找到', 'Unavailable') });
          check.addEventListener('change', () => {
            if (check.checked) selected.add(path);
            else selected.delete(path);
            update();
          });
        }
        offset += 80;
        if (offset < results.length) {
          const next = list.createEl('button', { type: 'button', text: t('更多', 'More') });
          next.addEventListener('click', () => { next.remove(); more(); });
        }
      };
      more();
      list.scrollTop = 0;
    };
    search.addEventListener('input', render);
    apply.addEventListener('click', () => {
      const paths = cleanGraphFolders([...selected]);
      if (paths.length) this.manager.setScope(paths, nested.checked, this);
    });
    update();
    render();
  }
  follow(path: string): void {
    if (path === this.root) return;
    this.root = path;
    if (!this.host.settings.graphFolders.length) this.changed();
  }
  redraw() {
    this.plot?.draw();
  }
  changed(path?: string): void {
    if (!this.opened) return;
    if (path && !inGraphFolders(path, this.host.settings.graphFolders, this.host.settings.graphSubfolders)) return;
    if (path && path !== this.root && !this.files.has(path) && this.graph && !this.graph.unchecked.has(path)) return;
    // Keep the path in scope while a previous read is pending so a second edit also cancels it.
    if (path) this.files.set(path, undefined);
    else this.files.clear();
    this.epoch++;
    this.dirty = true;
    if (this.pending !== undefined) this.rootEl.ownerDocument.defaultView?.clearTimeout(this.pending);
    this.pending = this.rootEl.ownerDocument.defaultView?.setTimeout(
      () => {
        this.pending = undefined;
        this.resume();
      },
      path ? 520 : 60
    );
  }
  resume(): void {
    if (
      !this.opened ||
      !this.dirty ||
      this.pending !== undefined ||
      !this.rootEl.clientWidth ||
      !this.rootEl.clientHeight
    )
      return;
    this.dirty = false;
    const epoch = this.epoch;
    void this.reload(epoch).catch((e) => {
      if (this.opened && epoch === this.epoch) this.status.textContent = t('加载失败，请刷新', 'Could not load. Refresh to retry.');
      console.error('Reference Buoys: graph', e);
    });
  }
  private async reload(epoch: number): Promise<void> {
    const host = this.host;
    const { graphFolders, graphSubfolders } = host.settings;
    const include = graphFolders.length ? (path: string) => inGraphFolders(path, graphFolders, graphSubfolders) : undefined;
    const root = include ? '' : this.root ?? '';
    if (!root && !include) {
      this.status.textContent = t('请先打开一篇笔记', 'Open a note first');
      return;
    }
    const current = () => this.opened && this.epoch === epoch;
    const resolve = (link: string, path: string) => host.headingPath(link, path);
    const exists = (path: string) => host.app.vault.getAbstractFileByPath(path) instanceof TFile;
    const pending = new Set<string>();
    if (include) {
      const seen = new Set<string>();
      const todo = graphFolders.map(path => host.app.vault.getFolderByPath(path));
      while (todo.length) {
        const directory = todo.pop();
        if (!directory || seen.has(directory.path)) continue;
        seen.add(directory.path);
        for (const item of directory.children) {
          if (item instanceof TFolder && graphSubfolders) todo.push(item);
          if (item instanceof TFile && item.extension.toLowerCase() === 'md' && include(item.path)) pending.add(item.path);
        }
      }
    } else {
      pending.add(root);
      if (this.folder) for (const path of host.siblingMarkdownPaths(root)) pending.add(path);
    }
    const found = new Map<string, GraphFile>(),
      missed = new Set<string>();
    const win = this.rootEl.ownerDocument.defaultView!;
    let start = win.performance.now();
    const read = async (paths: Iterable<string>) => {
      for (const path of paths) {
        if (!current()) return;
        if (found.has(path) || missed.has(path) || !exists(path)) continue;
        let file = this.files.get(path);
        if (!file) {
          try {
            const index = await host.getIndex(path, false);
            if (!current()) return;
            if (index) file = summarizeGraphFile(path, index);
          } catch {
            missed.add(path);
          }
        }
        if (file) found.set(path, file);
        else missed.add(path);
        if (win.performance.now() - start > 13) {
          this.status.textContent = t('正在核对 ', 'Checking ') + found.size;
          await new Promise<void>((ok) => win.setTimeout(ok, 0));
          start = win.performance.now();
        }
      }
    };
    await read(pending);
    if (!current()) return;
    if (!include) {
      const direct = new Set<string>();
      for (const f of found.values())
        for (const ref of f.citations) {
          const p = graphDestination(f.path, ref, resolve);
          if (p && !pending.has(p)) direct.add(p);
        }
      await read(direct);
    }
    if (!current()) return;
    this.files = found;
    const graph = buildGraph([...found.values()], root, resolve, exists, sectionOffset, include);
    for (const p of missed) graph.unchecked.add(p);
    this.graph = graph;
    if (this.previous !== root) {
      this.query.value = '';
      if (!this.choosing) this.detail.hidden = true;
    }
    this.plot?.set(graph, root, this.previous === root);
    this.previous = root;
    this.issueButton.toggleClass('has-issues', !!graph.issues.length);
    this.issueButton.setAttribute('aria-label', t('待核对', 'Needs review') + ' ' + graph.issues.length);
    const total = graph.edges.reduce((n, e) => n + e.hits.length, 0);
    this.status.textContent = !include && !found.has(root)
      ? t('笔记不可用', 'Note unavailable')
      : t(`${graph.notes.length} 篇 · ${total} 处引用`, `${graph.notes.length} notes · ${total} references`) +
        (graph.unchecked.size ? t(' · 部分未检查', ' · Partial') : '');
    this.status.title = include ? graphFolders.join('\n') :
      root +
      ' · ' +
      (this.folder
        ? t('同文件夹与直接目标', 'Folder and direct targets')
        : t('本篇与直接目标', 'Current note and direct targets'));
    if (this.choosing) return;
    if (this.query.value) this.search();
    else if (!this.detail.hidden) this.clearPanel();
  }
  private endScope(): void {
    this.choosing = false;
    this.detail.removeClass('reflo-graph-scope');
    this.scopeButton.setAttribute('aria-expanded', 'false');
  }
  private clearPanel() {
    this.endScope();
    this.query.value = '';
    this.detail.hidden = true;
    this.detail.empty();
    this.plot?.select();
  }
  private panel(title: string) {
    this.endScope();
    this.detail.empty();
    this.detail.hidden = false;
    const header = this.detail.createDiv({ cls: 'reflo-graph-heading' });
    header.createEl('strong', { text: title });
    iconButton(header, 'x', t('关闭', 'Close'), () => this.clearPanel());
    this.detail.scrollTop = 0;
  }
  private entry(label: string, text: string, fn: () => void) {
    const button = this.detail.createEl('button', { type: 'button', cls: 'reflo-graph-row' });
    button.createEl('small', { text: label });
    button.createSpan({ text });
    button.addEventListener('click', fn);
  }
  private search() {
    const term = this.query.value.trim().toLowerCase();
    if (!term || !this.graph) {
      this.clearPanel();
      return;
    }
    this.panel(t('查找节点', 'Find a node'));
    const needle = term.replace(/^@\{(.*)\}$/, '$1');
    const hits = this.graph.nodes.filter((n) => n.title.toLowerCase().includes(needle));
    hits.sort((a, b) => Number(b.label.toLowerCase() === needle) - Number(a.label.toLowerCase() === needle));
    const notes = this.graph.notes.filter((n) => n.path.toLowerCase().includes(needle));
    for (const doc of notes.slice(0, 16)) this.entry(t('笔记', 'Note'), doc.path, () => this.plot?.focus(doc.path));
    for (const n of hits.slice(0, 64)) this.entry(n.note.path, n.title, () => this.showNode(n));
    if (!notes.length && !hits.length) this.detail.createEl('p', { text: t('没有匹配的节点', 'No matching nodes') });
    if (notes.length > 16 || hits.length > 64)
      this.detail.createEl('p', { text: t('请继续输入以缩小范围', 'Keep typing to narrow the results') });
  }
  private showNode(n: GraphNode, source?: boolean) {
    const plot = this.plot;
    if (!plot) return;
    this.query.value = '';
    this.panel(n.title);
    plot.select(n, true);
    this.detail.createEl('small', { text: n.note.path + ' · ' + t('行 ', 'Line ') + (n.line + 1) });
    const opts = this.detail.createDiv({ cls: 'reflo-graph-actions' });
    if (n.kind !== 'note') {
      const preview = opts.createEl('button', { text: t('预览', 'Preview'), type: 'button' });
      preview.addEventListener('click', () => {
        const origin = { path: n.note.path, from: n.from, to: n.from };
        if (n.kind === 'heading')
          void this.host.previews.open(
            preview,
            { kind: 'heading', linkpath: '', label: n.label, key: n.key, headingFrom: n.from },
            origin,
            true
          );
        else if (n.kind !== 'note')
          void this.host.previews.open(preview, { kind: n.kind, key: n.key, label: n.label }, origin, true);
      });
    }
    const open = opts.createEl('button', { text: t('打开原文', 'Open source'), type: 'button' });
    open.addEventListener('click', () => void this.locate(n.note.path, n.line));
    const out = n.outgoing.filter((e) => enabled(e, plot.filters)),
      incoming = n.incoming.filter((e) => enabled(e, plot.filters));
    const direction = source ?? incoming.length === 0;
    const tabs = this.detail.createDiv({ cls: 'reflo-graph-actions' });
    for (const outgoing of [false, true]) {
      const count = (outgoing ? out : incoming).reduce((v, e) => v + e.hits.length, 0);
      const btn = tabs.createEl('button', {
        type: 'button',
        text: (outgoing ? t('引用', 'Outgoing') : t('被引用', 'Incoming')) + ' ' + count
      });
      btn.toggleClass('is-current', direction === outgoing);
      btn.addEventListener('click', () => this.showNode(n, outgoing));
    }
    const list = (direction ? out : incoming).flatMap((e) => e.hits.map((hit) => ({ e, hit })));
    let offset = 0;
    const more = () => {
      for (const { e, hit } of list.slice(offset, offset + 40)) {
        const other = direction ? e.target : e.source;
        this.entry(other.note.title + ' · ' + other.title + '　↗', hit.excerpt, () => this.showNode(other));
        const line = this.detail.createEl('button', {
          type: 'button',
          cls: 'reflo-graph-location',
          text: t('查看原句', 'Open passage') + ' · ' + (hit.line + 1)
        });
        line.addEventListener('click', () => void this.locate(e.source.note.path, hit.line, hit.from, hit.raw));
      }
      offset += 40;
      if (offset < list.length) {
        const next = this.detail.createEl('button', { type: 'button', text: t('更多', 'More') });
        next.addEventListener('click', () => {
          next.remove();
          more();
        });
      }
    };
    more();
  }
  private async locate(path: string, line: number, from?: number, raw?: string) {
    try {
      const file = this.app.vault.getAbstractFileByPath(path);
      if (!(file instanceof TFile)) throw new Error('Missing note');
      if (from !== undefined && raw !== undefined) {
        const index = await this.host.getIndex(path, false);
        if (index?.source.slice(from, from + raw.length) !== raw) {
          new Notice(t('原文有变化，请刷新图谱。', 'Source changed. Refresh the graph.'));
          this.changed(path);
          return;
        }
      }
      if (!this.opened) return;
      const leaf = this.app.workspace.getLeaf('tab');
      await leaf.openFile(file, { active: true, eState: { line } });
    } catch {
      new Notice(t('无法打开原文。', 'Could not open the note.'));
    }
  }
  private problems(i?: number) {
    const graph = this.graph;
    if (!graph) return;
    this.query.value = '';
    this.panel(t('待核对', 'Needs review') + ' · ' + graph.issues.length);
    this.plot?.select(i === undefined ? undefined : graph.issues[i]?.source, true);
    if (!graph.issues.length)
      this.detail.createEl('p', {
        text: t('已检查的引用中没有发现问题。', 'No issues found among checked references.')
      });
    const list = graph.issues.slice();
    if (i !== undefined) list.unshift(...list.splice(i, 1));
    let offset = 0;
    const more = () => {
      for (const issue of list.slice(offset, offset + 60)) {
        const path = issue.source.note.path;
        this.entry(
          labelFor(issue.kind) + ' · ' + path + ' · ' + (issue.line + 1),
          issue.raw,
          () => void this.locate(path, issue.line)
        );
      }
      offset += 60;
      if (offset < list.length) {
        const next = this.detail.createEl('button', { type: 'button', text: t('更多', 'More') });
        next.addEventListener('click', () => {
          next.remove();
          more();
        });
      }
    };
    more();
    if (graph.unchecked.size) {
      this.detail.createEl('p', { text: t('尚未检查', 'Not checked') + ' · ' + graph.unchecked.size });
      for (const path of [...graph.unchecked].slice(0, 20)) this.detail.createEl('small', { text: path });
    }
  }
  private options() {
    const plot = this.plot;
    if (!plot) return;
    this.query.value = '';
    this.panel(t('图谱显示', 'Display options'));
    const row = this.detail.createEl('label', { text: t('连线密度', 'Link density') });
    const range = row.createEl('input', { type: 'range', attr: { min: '0', max: '100' } });
    range.value = String(plot.filters.density);
    range.addEventListener('input', () => {
      plot.filters.density = Number(range.value);
      plot.draw();
    });
    for (const [key, text] of [
      ['external', t('跨笔记连线', 'Links between notes')],
      ['numbered', t('编号引用', 'Numbered references')],
      ['headings', t('笔记与章节双链', 'Note and heading links')],
      ['warnings', t('待核对标记', 'Review markers')]
    ] as const) {
      const label = this.detail.createEl('label', { text });
      const cb = label.createEl('input', { type: 'checkbox' });
      cb.checked = plot.filters[key];
      cb.addEventListener('change', () => {
        plot.filters[key] = cb.checked;
        plot.draw();
      });
    }
    this.detail.createEl('p', {
      text: t(
        '大球是笔记，圆环是小节，实心点是编号。点大球放大，点小球看直接引用。',
        'Each cloud is a note. Rings are sections, dots are labels. Select a cloud to zoom or a node to inspect links.'
      )
    });
  }
  async onClose(): Promise<void> {
    this.dispose();
  }
  dispose(): void {
    this.opened = false;
    this.epoch++;
    if (this.pending !== undefined) this.contentEl.ownerDocument.defaultView?.clearTimeout(this.pending);
    this.observer?.disconnect();
    this.plot?.destroy();
    this.plot = undefined;
    this.files.clear();
    this.graph = undefined;
    this.manager.remove(this);
    this.contentEl.empty();
  }
}
