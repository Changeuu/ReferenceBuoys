// A deliberately small Obsidian API substitute for component tests, not an app emulator.
import { StateField } from '@codemirror/state';
import MarkdownIt from 'markdown-it';
declare global { interface Window { MathJax: any; lab: any } }
export const Platform = { isMobile: new URLSearchParams(location.search).has('mobile') };
export const editorLivePreviewField = StateField.define<boolean>({ create: () => true, update: value => value });
export const editorInfoField = StateField.define<any>({ create: () => (window as any).__info, update: value => value });
export class Component {
  cleanups: Array<() => void> = [];
  load() {} unload() { this.cleanups.splice(0).forEach(fn => fn()); }
  register(fn: () => void) { this.cleanups.push(fn); }
}
interface TestKeymapHandler {
  scope: Scope; modifiers: string | null; key: string | null;
  func: (event: KeyboardEvent, context: any) => unknown;
}
/** Registration only. Tests that need keymap routing own their window listener
 * and scope stack; other component tests keep their existing keyboard setup. */
export class Scope {
  keys: TestKeymapHandler[] = [];
  constructor(public parent?: Scope) {}
  register(modifiers: string[] | null, key: string | null, func: TestKeymapHandler['func']): TestKeymapHandler {
    const handler = { scope: this, modifiers: modifiers?.join(',') ?? null, key, func };
    this.keys.push(handler); return handler;
  }
  unregister(handler: TestKeymapHandler): void {
    const at = this.keys.indexOf(handler); if (at >= 0) this.keys.splice(at, 1);
  }
}
export class TFolder { children: Array<TFile | TFolder> = []; constructor(public path: string) {} }
export class TFile {
  parent!: TFolder;
  get extension() { return this.path.split('.').at(-1) ?? ''; }
  get name() { return this.path.split('/').at(-1)!; }
  get basename() { return this.name.replace(/\.[^.]*$/, ''); }
  constructor(public path: string) {}
}
export class MarkdownView {
  file: any; contentEl!: HTMLElement; editor: any; leaf: any;
  getMode() { return 'source'; }
  setEphemeralState() {}
}
const version = (new URLSearchParams(location.search).get('api') ?? '1.13.0').split('.').map(Number);
export function requireApiVersion(minimum: string): boolean {
  const wanted = minimum.split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    const delta = (version[i] ?? 0) - (wanted[i] ?? 0);
    if (delta) return delta > 0;
  }
  return true;
}
export function getLanguage() {
  if (!requireApiVersion('1.8.7')) throw new Error('Language API unavailable');
  return 'zh';
}
export class ItemView extends Component {
  contentEl = document.createElement('div');
  app: any;
  constructor(public leaf:any) { super(); this.app=leaf.app; }
  async setState(_state: any, _result: any) {}
}
export class Plugin extends Component {
  views = new Map<string, any>();
  registerView(type:string, factory:any) { this.views.set(type, factory); }
  ribbon = new Map<string, HTMLElement>();
  addRibbonIcon(icon: string, title: string, action: (event: MouseEvent) => void) {
    const el = document.createElement('div');
    el.title = title;
    el.addEventListener('click', action);
    this.ribbon.set(icon, el);
    this.register(() => this.ribbon.delete(icon));
    return el;
  }
  extensions: any[] = []; commands: any[] = []; processors: any[] = [];
  constructor(public app: any, public manifest: any) { super(); }
  async loadData() { return structuredClone((window as any).savedData ?? null); }
  async saveData(data: any) { (window as any).savedData = structuredClone(data); }
  addSettingTab() {} registerEditorSuggest() {}
  registerEditorExtension(extension: any) { this.extensions.push(extension); }
  registerMarkdownPostProcessor(fn: any) { this.processors.push(fn); }
  registerEvent() {}
  registerDomEvent(el: EventTarget, type: string, fn: EventListener, options?: any) { el.addEventListener(type, fn, options); this.register(() => el.removeEventListener(type, fn, options)); }
  addCommand(command: any) { this.commands.push(command); }
}
export class PluginSettingTab { containerEl: any; constructor(..._args: any[]) {} }
export class Setting {
  row: HTMLElement; name: HTMLElement; infoEl: HTMLElement;
  constructor(parent: HTMLElement) {
    this.row = parent.createDiv({ cls: 'setting-item' });
    this.infoEl = this.row.createDiv({ cls: 'setting-item-info' });
    this.name = this.infoEl.createDiv({ cls: 'setting-item-name' });
  }
  setName(value: string) { this.name.textContent = value; return this; }
  setHeading() { this.row.classList.add('setting-item-heading'); return this; }
  setDesc(value: string) { this.infoEl.createEl('p', { text: value, cls: 'setting-item-description' }); return this; }
  addToggle(fn: any) {
    const input = this.row.createEl('input', { type: 'checkbox', attr: { 'aria-label': this.name.textContent! } });
    const api = { setValue(value: boolean) { input.checked = value; return api; },
      onChange(callback: any) { input.addEventListener('change', () => callback(input.checked)); return api; } };
    fn(api); return this;
  }
  addSlider(fn: any) {
    const input = this.row.createEl('input', { type: 'range' });
    const api = { setLimits(min: number, max: number, step: number) { input.min = String(min); input.max = String(max); input.step = String(step); return api; },
      setValue(value: number) { input.value = String(value); return api; }, setDynamicTooltip() { return api; },
      onChange(callback: any) { input.addEventListener('input', () => callback(Number(input.value))); return api; } };
    fn(api); return this;
  }
  addDropdown(fn: any) {
    const input = this.row.createEl('select');
    const api = { addOptions(options: Record<string, string>) { for (const [value, text] of Object.entries(options)) input.createEl('option', { value, text }); return api; },
      setValue(value: string) { input.value = value; return api; },
      onChange(callback: any) { input.addEventListener('change', () => callback(input.value)); return api; } };
    fn(api); return this;
  }
  addButton(fn: any) {
    const input = this.row.createEl('button');
    const api = { setButtonText(value: string) { input.textContent = value; return api; },
      onClick(callback: any) { input.addEventListener('click', callback); return api; } };
    fn(api); return this;
  }
}
export class EditorSuggest<T> { limit = 0; context: any; constructor(..._args: any[]) {} close() {} }
export class Notice { constructor(message: string) { (window as any).notices.push(message); } }
export class Modal {
  modalEl = document.createElement('div');
  titleEl = document.createElement('h2'); contentEl = document.createElement('div');
  constructor(public app: any, ..._args: any[]) { this.modalEl.className = 'test-modal'; this.modalEl.append(this.titleEl, this.contentEl); }
  open() { document.body.appendChild(this.modalEl); this.onOpen(); }
  close() { this.onClose(); this.modalEl.remove(); }
  onOpen() {} onClose() {}
}
export class Menu {
  private items: any[] = [];
  addItem(fn: any) {
    const item = { title: '', action: () => {}, setTitle(value: string) { this.title = value; return this; },
      setIcon() { return this; }, onClick(value: () => void) { this.action = value; return this; } };
    fn(item); this.items.push(item); return this;
  }
  showAtMouseEvent(event: MouseEvent) { return this.showAtPosition({ x: event.clientX, y: event.clientY }); }
  showAtPosition(position: { x: number; y: number }) {
    document.querySelectorAll('.test-menu').forEach(el => el.remove());
    const menu = document.body.createDiv({ cls: 'test-menu', attr: { role: 'menu' } });
    Object.assign(menu.style, { position: 'fixed', left: `${Math.min(position.x, innerWidth - 130)}px`,
      top: `${Math.min(position.y, innerHeight - 60)}px`, zIndex: '9999', background: 'white', padding: '8px' });
    for (const item of this.items) {
      const button = menu.createEl('button', { text: item.title, attr: { role: 'menuitem' } });
      button.addEventListener('click', () => { menu.remove(); item.action(); });
    }
    return this;
  }
}
export function setIcon(el: HTMLElement, name: string) {
  const paths: Record<string, string> = {
    bookmark: '<path d="M6 3h12a1 1 0 0 1 1 1v17l-7-4-7 4V4a1 1 0 0 1 1-1Z"/>',
    x: '<path d="m6 6 12 12M6 18 18 6"/>', pin: '<path d="m16 3 5 5-4 1-4 4v4l-3-3-6 6 6-6-3-3h4l4-4z"/>',
    'pin-off': '<path d="m16 3 5 5-4 1-4 4v4l-3-3-6 6M3 3l18 18"/>', sigma: '<path d="M19 4H5l8 8-8 8h14"/>',
    image: '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="m3 17 6-6 4 4 3-3 5 5"/><circle cx="15" cy="8" r="1"/>',
    'table-2': '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 9h18M9 9v12"/>',
    'arrow-up-right': '<path d="M7 17 17 7M7 7h10v10"/>',
    'maximize-2': '<path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7"/>',
    'minimize-2': '<path d="M4 14h6v6M20 10h-6V4M14 10l7-7M10 14l-7 7"/>',
    folder: '<path d="M3 6a2 2 0 0 1 2-2h5l2 3h8a1 1 0 0 1 1 1v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/>',
    'circle-alert': '<circle cx="12" cy="12" r="9"/><path d="M12 7v6m0 3v.1"/>',
    'sliders-horizontal': '<path d="M3 6h18M3 12h18M3 18h18M7 4v4m9 2v4m-7 2v4"/>',
    scan: '<path d="M4 9V4h5m6 0h5v5m0 6v5h-5m-6 0H4v-5"/>',
    'refresh-cw': '<path d="M20 10a8 8 0 0 0-15-2M20 5v5h-5M4 14a8 8 0 0 0 15 2M4 19v-5h5"/>',
    plus: '<path d="M4 12h16M12 4v16"/>',
    minus: '<path d="M4 12h16"/>',
    expand: '<path d="M4 4h5m-5 0v5m0-5 5 5m11 11h-5m5 0v-5m0 5-5-5M20 4h-5m5 0v5m0-5-5 5M4 20h5m-5 0v-5m0 5 5-5"/>',
    'chevron-down': '<path d="m6 9 6 6 6-6"/>'
  };
  el.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">${paths[name] ?? '<circle cx="12" cy="12" r="8"/>'}</svg>`;
}
export function renderMath(math: string, display: boolean) { return window.MathJax.tex2chtml(math, { display }); }
export async function loadMathJax() { await window.MathJax.startup.promise; }
export async function finishRenderMath() {
  const mathDocument = window.MathJax.startup.document;
  const style = mathDocument.outputJax.styleSheet(mathDocument);
  const previous = document.getElementById('MJX-CHTML-styles');
  if (previous && previous !== style) previous.remove();
  if (!style.isConnected) document.head.appendChild(style);
}
const md = new MarkdownIt({ html: false });
md.block.ruler.before('fence', 'math_block', (state, startLine, endLine, silent) => {
  const start = state.bMarks[startLine] + state.tShift[startLine];
  if (state.src.slice(start, start + 2) !== '$$') return false;
  const end = state.src.indexOf('$$', start + 2);
  if (end < 0 || end >= (state.bMarks[endLine] ?? state.src.length)) return false;
  if (silent) return true;
  let nextLine = startLine + 1;
  while (nextLine < endLine && state.bMarks[nextLine] < end + 2) nextLine++;
  const token = state.push('math_block', '', 0);
  // Markdown-it has removed blockquote prefixes in its line offsets.
  const block = state.getLines(startLine, nextLine, state.blkIndent, false).trim();
  token.content = block.slice(2, block.lastIndexOf('$$'));
  token.map = [startLine, nextLine]; token.block = true;
  state.line = nextLine;
  return true;
}, { alt: ['paragraph', 'reference', 'blockquote', 'list'] });
md.renderer.rules.math_block = (tokens, idx) => renderMath(tokens[idx].content, true).outerHTML;
md.inline.ruler.before('escape', 'math', (state, silent) => {
  if (state.src[state.pos] !== '$') return false;
  const end = state.src.indexOf('$', state.pos + 1);
  if (end < 0) return false;
  if (!silent) { const token = state.push('math', '', 0); token.content = state.src.slice(state.pos + 1, end); }
  state.pos = end + 1; return true;
});
md.renderer.rules.math = (tokens, idx) => renderMath(tokens[idx].content, false).outerHTML;
export class MarkdownRenderer {
  static async render(_app: any, source: string, el: HTMLElement, _path: string, _component: any) {
    const expanded = source.replace(/!\[\[([^\]|]+)(?:\|[^\]]+)?\]\]/g, (_, name) => `![](/examples/${encodeURIComponent(name)})`);
    el.dataset.renderPath = _path;
    el.innerHTML = md.render(expanded);
    await finishRenderMath();
  }
}

function create(doc: Document, tag: string, options?: any, callback?: (el: HTMLElement) => void, parent?: Node) {
  const el = doc.createElement(tag);
  if (typeof options === 'string') el.className = options;
  else if (options) {
    if (options.cls) el.className = options.cls;
    if (options.text !== undefined) {
      if (typeof options.text === 'string') el.textContent = options.text;
      else el.appendChild(options.text);
    }
    if (options.type) el.setAttribute('type', options.type);
    if (options.value !== undefined) (el as HTMLInputElement).value = options.value;
    for (const [name, value] of Object.entries(options.attr ?? {})) el.setAttribute(name, String(value));
  }
  const destination = parent ?? options?.parent;
  if (destination) {
    if (options?.prepend) destination.insertBefore(el, destination.firstChild);
    else destination.appendChild(el);
  }
  callback?.(el); return el;
}
/** Match the public Obsidian helpers in each browser realm used by the fixture.
 * Global factories stay detached; Node factories append to their owner node. */
export function installDOMHelpers(win: Window & typeof globalThis): void {
  const doc = win.document;
  Object.assign(win, {
    createEl: (tag: string, options?: any, callback?: (el: HTMLElement) => void) => create(doc, tag, options, callback),
    createDiv: (options?: any, callback?: (el: HTMLElement) => void) => create(doc, 'div', options, callback),
    createSpan: (options?: any, callback?: (el: HTMLElement) => void) => create(doc, 'span', options, callback),
    createFragment: (callback?: (fragment: DocumentFragment) => void) => {
      const fragment = doc.createDocumentFragment(); callback?.(fragment); return fragment;
    },
  });
  Object.assign(win.Node.prototype, {
    empty() { while (this.firstChild) this.removeChild(this.firstChild); },
    instanceOf(type: { name: string }) {
      const ownWindow = this.ownerDocument?.defaultView ?? this.defaultView ?? win;
      const ownType = ownWindow[type.name];
      return typeof ownType === 'function' && this instanceof ownType || this instanceof (type as any);
    },
    createEl(tag: string, options?: any, callback?: (el: HTMLElement) => void) { return create(this.ownerDocument ?? this, tag, options, callback, this); },
    createDiv(options?: any, callback?: (el: HTMLElement) => void) { return create(this.ownerDocument ?? this, 'div', options, callback, this); },
    createSpan(options?: any, callback?: (el: HTMLElement) => void) { return create(this.ownerDocument ?? this, 'span', options, callback, this); },
  });
  Object.assign(win.HTMLElement.prototype, {
    setText(text: string) { this.textContent = text; },
    setCssStyles(styles: Partial<CSSStyleDeclaration>) { Object.assign(this.style, styles); },
    setCssProps(props: Record<string, string>) { for (const [name, value] of Object.entries(props)) this.style.setProperty(name, value); },
    addClass(...classes: string[]) { this.classList.add(...classes); },
    removeClass(...classes: string[]) { this.classList.remove(...classes); },
    toggleClass(name: string, value: boolean) { this.classList.toggle(name, value); }
  });
}
installDOMHelpers(window);
Object.assign(window, { installObsidianDOMHelpers: installDOMHelpers });

// Tests exercise our routing/bounds; real Obsidian supplies its own heading matcher.
export function resolveSubpath(cache: any, subpath: string) {
  const normalize = (s: string) => s.replace(/[*_`]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
  const segments = subpath.slice(1).split('#').map(normalize);
  let candidates = cache.headings, current: any;
  for (const segment of segments) {
    current = candidates.find((h: any) => normalize(h.heading) === segment);
    if (!current) return null;
    const tail = candidates.slice(candidates.indexOf(current) + 1);
    const stop = tail.findIndex((h: any) => h.level <= current.level);
    candidates = tail.slice(0, stop < 0 ? undefined : stop);
  }
  return { type: 'heading', current };
}
