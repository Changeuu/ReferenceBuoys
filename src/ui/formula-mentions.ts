import { queryFormulaMentions, type FormulaMention, type FormulaMentionScope,
  type FormulaMentionSource, type FormulaMentionTarget } from '../core/formula-mentions';
export type { FormulaMention, FormulaMentionTarget } from '../core/formula-mentions';

export interface FormulaMentionsHost extends FormulaMentionSource {
  /** Return false when the original token/definition no longer matches. */
  followMention(mention: FormulaMention): Promise<boolean>;
}
export interface FormulaMentionsOptions { sourcePath?: string }

/** A small, explicitly queried panel. It does not subscribe to editor/vault
 * updates; refreshing or changing scope is always a reader action. */
export class FormulaMentions {
  private readonly abort = new AbortController();
  private rows = new AbortController();
  private request?: AbortController;
  private generation = 0;
  private disposed = false;
  private opened = false;
  private scope: FormulaMentionScope = 'note';
  private readonly status: HTMLElement;
  private readonly list: HTMLElement;
  private readonly scopeButtons = new Map<FormulaMentionScope, HTMLButtonElement>();

  constructor(private container: HTMLElement, private host: FormulaMentionsHost,
    private target: FormulaMentionTarget, private options: FormulaMentionsOptions = {}) {
    const doc = container.ownerDocument;
    container.replaceChildren(); container.classList.add('reflo-formula-mentions'); container.hidden = false;
    const header = doc.createElement('div'); header.className = 'reflo-formula-mentions-header'; container.appendChild(header);
    const title = doc.createElement('strong'); title.textContent = '引用处'; header.appendChild(title);
    const refresh = this.button(header, '刷新'); refresh.setAttribute('aria-label', '重新查找引用处');
    refresh.addEventListener('click', () => { void this.load(this.scope); }, { signal: this.abort.signal });
    const scopes = doc.createElement('div'); scopes.className = 'reflo-formula-mentions-scopes'; container.appendChild(scopes);
    const sourceIsSibling = options.sourcePath && options.sourcePath !== target.path
      && options.sourcePath.slice(0, options.sourcePath.lastIndexOf('/') + 1) === target.path.slice(0, target.path.lastIndexOf('/') + 1);
    for (const [scope, label] of [['note', sourceIsSibling ? '本篇及来源' : '本篇'], ['folder', '同文件夹']] as const) {
      const button = this.button(scopes, label); button.className = 'reflo-formula-mentions-scope';
      button.setAttribute('aria-pressed', String(scope === 'note')); this.scopeButtons.set(scope, button);
      button.addEventListener('click', () => { void this.load(scope); }, { signal: this.abort.signal });
    }
    this.status = doc.createElement('p'); this.status.className = 'reflo-formula-mentions-status';
    this.status.setAttribute('role', 'status'); container.appendChild(this.status);
    this.list = doc.createElement('ul'); this.list.className = 'reflo-formula-mentions-list'; container.appendChild(this.list);
  }

  async open(): Promise<void> {
    if (this.opened || this.disposed) return;
    this.opened = true; await this.load('note');
  }

  /** Record the latest resolved definition without starting another query. */
  updateTargetFrom(from: number): void {
    if (!this.disposed) this.target = { ...this.target, from };
  }

  private button(parent: HTMLElement, text: string): HTMLButtonElement {
    const button = parent.ownerDocument.createElement('button'); button.type = 'button'; button.textContent = text;
    parent.appendChild(button); return button;
  }

  private async load(scope: FormulaMentionScope): Promise<void> {
    if (this.disposed) return;
    this.scope = scope; this.request?.abort(); this.rows.abort(); this.rows = new AbortController();
    const request = new AbortController(); this.request = request;
    const generation = ++this.generation;
    for (const [value, button] of this.scopeButtons) button.setAttribute('aria-pressed', String(value === scope));
    this.list.replaceChildren(); this.status.textContent = '加载中…'; this.container.setAttribute('aria-busy', 'true');
    try {
      const target = { ...this.target };
      const result = await queryFormulaMentions(this.host, target, scope, this.options.sourcePath, request.signal);
      if (this.disposed || generation !== this.generation) return;
      if (result.state !== 'ready') {
        this.status.textContent = result.state === 'missing' ? '此公式已不存在，请重新打开预览。' : '公式位置已变化，请重新打开预览。';
        return;
      }
      const messages: string[] = [];
      if (result.ambiguous) messages.push('本篇有多个同号公式，以下引用只指定编号。');
      if (result.unreadablePaths.length) messages.push('部分笔记暂时无法读取，可稍后刷新。');
      if (!result.mentions.length) messages.push(scope === 'folder' ? '同文件夹内暂无引用。' : '本篇及来源笔记暂无引用。');
      this.status.textContent = messages.join(' ');
      for (const mention of result.mentions) this.addMention(mention, generation);
    } catch {
      if (!this.disposed && generation === this.generation && !request.signal.aborted) this.status.textContent = '引用处加载失败，请重试。';
    } finally {
      if (!this.disposed && generation === this.generation) this.container.setAttribute('aria-busy', 'false');
    }
  }

  private addMention(mention: FormulaMention, generation: number): void {
    const item = this.list.ownerDocument.createElement('li'); this.list.appendChild(item);
    const button = this.button(item, ''); button.className = 'reflo-formula-mention';
    button.dataset.path = mention.path; button.dataset.from = String(mention.from); button.dataset.to = String(mention.to);
    const name = mention.path.split('/').at(-1)!.replace(/\.md$/i, '');
    const location = this.list.ownerDocument.createElement('span'); location.className = 'reflo-formula-mention-location';
    location.textContent = `${name} · 第 ${mention.line + 1} 行`;
    const excerpt = this.list.ownerDocument.createElement('span'); excerpt.className = 'reflo-formula-mention-excerpt'; excerpt.textContent = mention.excerpt;
    button.append(location, excerpt);
    button.setAttribute('aria-label', `${name}，第 ${mention.line + 1} 行：${mention.excerpt}`);
    button.addEventListener('click', async () => {
      if (this.disposed || generation !== this.generation) return;
      const buttons = [...this.list.querySelectorAll<HTMLButtonElement>('button')];
      for (const row of buttons) row.disabled = true;
      try {
        const followed = await this.host.followMention(mention);
        if (!followed && !this.disposed && generation === this.generation) this.status.textContent = '引用位置已变化，请刷新后再试。';
      } catch {
        if (!this.disposed && generation === this.generation) this.status.textContent = '暂时无法跳到该引用，请刷新后再试。';
      } finally {
        if (!this.disposed && generation === this.generation) for (const row of buttons) row.disabled = false;
      }
    }, { signal: this.rows.signal });
  }

  destroy(): void {
    if (this.disposed) return;
    this.disposed = true; this.generation++; this.request?.abort(); this.rows.abort(); this.abort.abort();
    this.container.replaceChildren(); this.container.classList.remove('reflo-formula-mentions');
    this.container.removeAttribute('aria-busy'); this.container.hidden = true;
  }
}
