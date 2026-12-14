import { Compartment, EditorSelection, EditorState } from '@codemirror/state';
import { EditorView, keymap, ViewPlugin, Decoration } from '@codemirror/view';
import { history, undo, redo } from '@codemirror/commands';
import { MarkdownRenderer, MarkdownView, Platform, Setting, TFile, TFolder, requireApiVersion, editorInfoField, editorLivePreviewField, renderMath, finishRenderMath } from './obsidian-stub';
import ReferenceBuoysPlugin from '../../src/main';
import { ReferenceSuggest } from '../../src/suggest';
import { renderConversionSettings } from '../../src/ui/conversion-settings';
import { indexDocument } from '../../src/core/parser';
import { ReferenceSettingsTab } from '../../src/settings';
import { highlightMathRow, mathText } from '../../src/ui/previews';

// Both conventional and fragmented spans represent native Live Preview output.
const nativeHeadingLinks = ViewPlugin.fromClass(class {
  decorations: any;
  constructor(v: EditorView) { this.decorations = this.build(v); }
  update(u: any) { if (u.docChanged || u.selectionSet) this.decorations = this.build(u.view); }
  build(v: EditorView) {
    const fragmented = new URLSearchParams(location.search).has('fragmented');
    return Decoration.set(indexDocument(v.state.doc.toString()).headingLinks.flatMap(r => {
      const text = v.state.doc.sliceString(r.from, r.to), pipe = text.indexOf('|');
      if (!fragmented) return [Decoration.mark({ class: 'cm-hmd-internal-link' }).range(r.from + (pipe >= 0 ? pipe + 1 : 2), r.to - 2)];
      if (pipe >= 0) return [Decoration.mark({ class: 'cm-link-alias' }).range(r.from + pipe + 1, r.to - 2)];
      const hash = r.from + text.indexOf('#');
      return [...(hash > r.from + 2 ? [Decoration.mark({ class: 'cm-hmd-internal-link' }).range(r.from + 2, hash)] : []),
        Decoration.mark({ class: 'cm-underline' }).range(hash + 1, r.to - 2)];
    }), true);
  }
}, { decorations: v => v.decorations });

async function boot() {
  await window.MathJax.startup.promise;
  (window as any).notices = [];
  document.body.classList.toggle('is-mobile', Platform.isMobile);
  const source = await (await fetch('/examples/引用浮标体验.md')).text();
  const file = new TFile('引用浮标体验.md');
  const view = new MarkdownView(); view.file = file; view.contentEl = document.querySelector('#editor')!;
  const files = new Map<string, { file: TFile; source: string }>([[file.path, { file, source }]]);
  const folders = new Map<string, TFolder>();
  const parentPath = (path: string) => path.slice(0, path.lastIndexOf('/') + 1).replace(/\/$/, '');
  const folderFor = (path: string): TFolder => {
    if (!folders.has(path)) {
      const folder = new TFolder(path);
      // Derive children from current file paths so old rename/delete tests also
      // model Obsidian's live folder tree, without a second stale file registry.
      Object.defineProperty(folder, 'children', { get: () => {
        const direct: Array<TFile | TFolder> = [], descendants = new Set<string>();
        const prefix = path ? `${path}/` : '';
        for (const { file: item } of files.values()) {
          if (parentPath(item.path) === path) direct.push(item);
          else if (item.path.startsWith(prefix)) {
            const first = item.path.slice(prefix.length).split('/')[0];
            descendants.add(prefix + first);
          }
        }
        return [...direct, ...[...descendants].map(folderFor)];
      } });
      folders.set(path, folder);
    }
    return folders.get(path)!;
  };
  const attachParent = (file: TFile) => Object.defineProperty(file, 'parent', { get: () => folderFor(parentPath(file.path)) });
  attachParent(file);
  const events = new Map<string, Array<(...args: any[]) => void>>();
  const on = (name: string, fn: (...args: any[]) => void) => { events.set(name, [...events.get(name) ?? [], fn]); };
  const emit = (name: string, ...args: any[]) => { for (const fn of events.get(name) ?? []) fn(...args); };
  const leaf: any = { view, tab: true, openFile: async (next: TFile) => {
    if (view.file) files.get(view.file.path)!.source = cm.state.doc.toString();
    view.file = next;
    cm.dispatch({ changes: { from: 0, to: cm.state.doc.length, insert: files.get(next.path)!.source }, selection: { anchor: 0 } });
    cm.scrollDOM.scrollTop = 0;
    plugin.refreshPanels();
  } }; view.leaf = leaf;
  const leaves: any[] = [leaf];
  let activeLeaf = leaf;
  const app: any = {
    loadLocalStorage: (key: string) => JSON.parse(localStorage.getItem('lab-vault:' + key) ?? 'null'),
    saveLocalStorage: (key: string, data: unknown) => data === null
      ? localStorage.removeItem('lab-vault:' + key) : localStorage.setItem('lab-vault:' + key, JSON.stringify(data)),
    vault: { on, getName: () => 'test-vault', getAbstractFileByPath: (path: string) => files.get(path)?.file ?? folders.get(path),
      cachedRead: async (file: TFile) => file.path === view.file.path ? cm.state.doc.toString() : files.get(file.path)?.source },
    metadataCache: { getFirstLinkpathDest: (linkpath: string, sourcePath: string) => {
      const target = linkpath.replace(/\.md$/, '') + '.md';
      const local = sourcePath.slice(0, sourcePath.lastIndexOf('/') + 1) + target;
      return files.get(local)?.file ?? files.get(target)?.file ?? [...files.values()].find(f => f.file.path.endsWith('/' + target))?.file;
    } },
    workspace: { containerEl: document.body, on, getLeavesOfType: () => leaves, getActiveViewOfType: () => activeLeaf.view,
      getActiveFile: () => activeLeaf.view.file, setActiveLeaf: (value: any) => {
        activeLeaf = value;
        if (value.tab) for (const candidate of leaves) if (candidate.tab && candidate.view.contentEl) candidate.view.contentEl.hidden = candidate !== value;
        emit('active-leaf-change');
      },
      getLeaf: (mode?: string | boolean) => {
        if (mode !== 'tab' && mode !== true) return activeLeaf;
        const created: any = { tab: true, view: { getViewType: () => 'empty' },
          detach: () => { const at = leaves.indexOf(created); if (at >= 0) leaves.splice(at, 1); created.view.contentEl?.remove(); plugin.refreshPanels(); },
          openFile: async (next: TFile, state: any) => {
            const pane = window.lab.addPane(next.path);
            leaves.splice(leaves.indexOf(pane.leaf), 1);
            created.view = pane.view; pane.view.leaf = created;
            created.openFile = pane.leaf.openFile;
            created.openState = state;
            created.view.contentEl.hidden = true;
            if (state?.eState) created.view.setEphemeralState(state.eState);
            plugin.refreshPanels();
          } };
        leaves.push(created); return created;
      }, onLayoutReady: (fn: any) => setTimeout(fn, 0) }
  };
  if (!requireApiVersion('1.8.7')) {
    delete app.loadLocalStorage;
    delete app.saveLocalStorage;
  }
  const plugin = new ReferenceBuoysPlugin(app, { id: 'reference-buoys' } as any);
  await plugin.onload();
  (window as any).__info = view;
  const readOnly = new Compartment();
  const cm = new EditorView({ parent: view.contentEl, state: EditorState.create({ doc: source, extensions: [
    editorInfoField, editorLivePreviewField,
    EditorState.allowMultipleSelections.of(true), readOnly.of(EditorState.readOnly.of(false)),
    ...plugin.extensions,
    nativeHeadingLinks,
    history(),
    keymap.of([{ key: 'Ctrl-Alt-r', run: () => { plugin.converter.convertEditor(view.editor); return true; } },
      // Test-only binding simulates a user assigning the new command in Obsidian.
      { key: 'Alt-d', run: () => { plugin.commands.find((c: any) => c.id === 'mark-selected-target').editorCallback(view.editor); return true; } },
      { key: 'Mod-z', run: undo, shift: redo }, { key: 'Mod-y', run: redo }]),
    EditorView.lineWrapping,
    EditorView.theme({ '&': { height: '100%' }, '.cm-scroller': { overflow: 'auto', fontFamily: 'inherit', fontSize: '16px', lineHeight: '1.85' }, '.cm-content': { padding: Platform.isMobile ? '20px 16px 160px' : '28px 50px 300px' } })
  ] }) });
  const offset = (pos: any) => cm.state.doc.line(pos.line + 1).from + pos.ch;
  const pos = (offset: number) => { const line = cm.state.doc.lineAt(offset); return { line: line.number - 1, ch: offset - line.from }; };
  view.editor = {
    getValue: () => cm.state.doc.toString(), getLine: (line: number) => cm.state.doc.line(line + 1).text,
    posToOffset: offset, offsetToPos: pos, getCursor: (side?: string) => pos(side === 'from' ? cm.state.selection.main.from : side === 'to' ? cm.state.selection.main.to : cm.state.selection.main.head),
    somethingSelected: () => cm.state.selection.ranges.some(r => !r.empty),
    replaceRange: (text: string, from: any, to = from) => cm.dispatch({ changes: { from: offset(from), to: offset(to), insert: text } }),
    replaceSelection: (text: string) => cm.dispatch(cm.state.replaceSelection(text)),
    setCursor: (position: any) => cm.dispatch({ selection: { anchor: offset(position) } }),
    focus: () => cm.focus()
  };
  const suggest = new ReferenceSuggest(plugin);
  window.lab = { plugin, cm, view, source, file, suggest, EditorView, EditorSelection,
    renderMath, finishRenderMath, MarkdownRenderer, highlightMathRow, mathText, app, files, leaf, leaves, emit,
    addPane: (path: string) => {
      const otherView = new MarkdownView(); otherView.file = files.get(path)!.file;
      otherView.contentEl = document.body.createDiv({ cls: 'test-other-pane' });
      Object.assign(otherView.contentEl.style, { height: Platform.isMobile ? 'calc(100vh - 82px)' : '500px',
        width: Platform.isMobile ? '100%' : '600px', position: 'relative', background: 'var(--background-primary)' });
      (window as any).__info = otherView;
      const otherCM = new EditorView({ parent: otherView.contentEl, state: EditorState.create({ doc: path === view.file.path ? cm.state.doc.toString() : files.get(path)!.source,
        extensions: [editorInfoField, editorLivePreviewField, ...plugin.extensions, nativeHeadingLinks, EditorView.theme({ '&': { height: '100%' }, '.cm-scroller': { overflow: 'auto' } })] }) });
      (window as any).__info = view;
      const otherLeaf: any = { view: otherView, openFile: async (file: TFile) => {
        files.get(otherView.file.path)!.source = otherCM.state.doc.toString(); otherView.file = file;
        otherCM.dispatch({ changes: { from: 0, to: otherCM.state.doc.length, insert: files.get(file.path)!.source }, selection: { anchor: 0 } });
      } };
      otherView.leaf = otherLeaf;
      otherView.editor = { getValue: () => otherCM.state.doc.toString(), getCursor: () => ({ line: 0, ch: 0 }),
        posToOffset: (p: any) => otherCM.state.doc.line(p.line + 1).from + p.ch,
        offsetToPos: (n: number) => { const line = otherCM.state.doc.lineAt(n); return { line: line.number - 1, ch: n - line.from }; } };
      leaves.push(otherLeaf); plugin.refreshPanels();
      return { view: otherView, cm: otherCM, leaf: otherLeaf };
    },
    addFile: (path: string, source: string) => {
      const file = new TFile(path); attachParent(file); files.set(path, { file, source }); emit('create', file); return file;
    },
    modifyFile: (path: string, source: string) => { const entry = files.get(path)!; entry.source = source; emit('modify', entry.file); },
    renameFile: (from: string, to: string) => {
      const entry = files.get(from)!; files.delete(from); entry.file.path = to; files.set(to, entry); emit('rename', entry.file, from);
    },
    deleteFile: (path: string) => { const entry = files.get(path)!; files.delete(path); emit('delete', entry.file); },
    openFile: async (path: string) => { await leaf.openFile(files.get(path)!.file); },
    readingLink: async (href: string, lineStart = 0) => {
      const el = view.contentEl.createDiv({ cls: 'test-reading markdown-preview-view' });
      const anchor = el.createEl('a', { cls: 'internal-link', text: href, attr: { href, 'data-href': href, tabindex: '0' } });
      for (const process of plugin.processors) await process(el, { sourcePath: view.file.path, getSectionInfo: () => ({ lineStart }) });
      return anchor;
    },
    reloadSettings: async () => {
      const fresh = new ReferenceBuoysPlugin(app, { id: 'reference-buoys' } as any);
      await fresh.onload(); const settings = fresh.settings; fresh.onunload(); fresh.unload(); return settings;
    },
    showSettings: (api: 'legacy' | 'declarative' = 'legacy') => {
      const tab = new ReferenceSettingsTab(app, plugin);
      tab.containerEl = document.body.createDiv({ cls: 'test-modal' });
      const render = () => {
        tab.containerEl.empty();
        const definitions = tab.getSettingDefinitions();
        for (const definition of definitions) {
          const row = new Setting(tab.containerEl).setName(definition.name);
          if (definition.desc) row.setDesc(definition.desc.toString());
          definition.render(row);
        }
        return definitions.map(({ name, aliases }) => ({ name, aliases }));
      };
      if (requireApiVersion('1.13.0')) tab.update = render;
      if (api === 'legacy') { tab.display(); return; }
      return render();
    },
    setReadOnly: (value: boolean) => cm.dispatch({ effects: readOnly.reconfigure(EditorState.readOnly.of(value)) }),
    undo: () => undo(cm), redo: () => redo(cm),
    showConversionSettings: () => {
      const el = document.createElement('div'); el.className = 'test-modal'; document.body.appendChild(el);
      renderConversionSettings(el, plugin);
    },
    reset: () => { plugin.previews.closeTransient(); plugin.clearBuoys(); cm.dispatch({ changes: { from: 0, to: cm.state.doc.length, insert: source }, selection: { anchor: 0 } }); cm.scrollDOM.scrollTop = 0; },
    index: () => plugin.getIndex(view.file.path),
    replace: (from: number, to: number, insert: string) => cm.dispatch({ changes: { from, to, insert } })
  };
  plugin.refreshPanels();
  document.documentElement.dataset.ready = 'true';
}
void boot().catch(error => { console.error(error); document.body.dataset.error = String(error); });
