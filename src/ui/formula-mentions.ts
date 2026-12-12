import { queryFormulaMentions, type FormulaMention, type FormulaMentionScope,
  type FormulaMentionSource, type FormulaMentionTarget } from '../core/formula-mentions';
export type { FormulaMention, FormulaMentionTarget } from '../core/formula-mentions';
import { t } from '../i18n';
import { iconButton } from './dom';

export interface FormulaMentionsHost extends FormulaMentionSource {
  /** Return false when the original token/definition no longer matches. */
  followMention(mention: FormulaMention): Promise<boolean>;
  previewMention(mention: FormulaMention): Promise<boolean>;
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
    container.replaceChildren(); container.classList.add('reflo-formula-mentions'); container.hidden = false;
    const header = container.createDiv({ cls: 'reflo-formula-mentions-header' });
    header.createEl('strong', { text: t('引用处', 'Citations') });
    const refresh = this.button(header, t('刷新', 'Refresh')); refresh.setAttribute('aria-label', t('重新查找引用处', 'Refresh citations'));
    refresh.addEventListener('click', () => { void this.load(this.scope); }, { signal: this.abort.signal });
    const scopes = container.createDiv({ cls: 'reflo-formula-mentions-scopes' });
    const sourceIsSibling = options.sourcePath && options.sourcePath !== target.path
      && options.sourcePath.slice(0, options.sourcePath.lastIndexOf('/') + 1) === target.path.slice(0, target.path.lastIndexOf('/') + 1);
    for (const [scope, label] of [['note', sourceIsSibling ? t('本篇及来源', 'Note and source') : t('本篇', 'This note')], ['folder', t('同文件夹', 'Same folder')]] as const) {
      const button = this.button(scopes, label); button.className = 'reflo-formula-mentions-scope';
      button.setAttribute('aria-pressed', String(scope === 'note')); this.scopeButtons.set(scope, button);
      button.addEventListener('click', () => { void this.load(scope); }, { signal: this.abort.signal });
    }
    this.status = container.createEl('p', { cls: 'reflo-formula-mentions-status', attr: { role: 'status' } });
    this.list = container.createEl('ul', { cls: 'reflo-formula-mentions-list' });
  }

  get currentScope(): FormulaMentionScope { return this.scope; }
  get scrollTop(): number { return this.container.scrollTop; }

  async open(scope: FormulaMentionScope = 'note', scrollTop = 0): Promise<void> {
    if (this.opened || this.disposed) return;
    this.opened = true; await this.load(scope);
    if (!this.disposed && this.scope === scope) this.container.scrollTop = scrollTop;
  }

  /** Record the latest resolved definition without starting another query. */
  updateTargetFrom(from: number): void {
    if (!this.disposed) this.target = { ...this.target, from };
  }

  private button(parent: HTMLElement, text: string): HTMLButtonElement {
    return parent.createEl('button', { type: 'button', text });
  }

  private async load(scope: FormulaMentionScope): Promise<void> {
    if (this.disposed) return;
    this.scope = scope; this.request?.abort(); this.rows.abort(); this.rows = new AbortController();
    const request = new AbortController(); this.request = request;
    const generation = ++this.generation;
    for (const [value, button] of this.scopeButtons) button.setAttribute('aria-pressed', String(value === scope));
    this.list.replaceChildren(); this.status.textContent = t('加载中…', 'Loading…'); this.container.setAttribute('aria-busy', 'true');
    try {
      const target = { ...this.target };
      const result = await queryFormulaMentions(this.host, target, scope, this.options.sourcePath, request.signal);
      if (this.disposed || generation !== this.generation) return;
      if (result.state !== 'ready') {
        this.status.textContent = result.state === 'missing' ? t('目标已不存在，请重新打开预览。', 'The target no longer exists. Reopen the preview.') : t('目标位置已变化，请重新打开预览。', 'The target moved. Reopen the preview.');
        return;
      }
      const messages: string[] = [];
      if (result.ambiguous) messages.push(t(target.key.startsWith('equation\u0000') ? '本篇有多个同号公式，以下引用只指定编号。' : '本篇有多个同号目标，以下引用只指定编号。', 'Several targets share this number. Citations only specify the number.'));
      if (result.unreadablePaths.length) messages.push(t('部分笔记暂时无法读取，可稍后刷新。', 'Some notes are unavailable. Refresh later.'));
      if (!result.mentions.length) messages.push(scope === 'folder' ? t('同文件夹内暂无引用。', 'No citations in this folder.') : t('本篇及来源笔记暂无引用。', 'No citations in the target or source note.'));
      this.status.textContent = messages.join(' ');
      for (const mention of result.mentions) this.addMention(mention, generation);
    } catch {
      if (!this.disposed && generation === this.generation && !request.signal.aborted) this.status.textContent = t('引用处加载失败，请重试。', 'Unable to load citations. Please try again.');
    } finally {
      if (!this.disposed && generation === this.generation) this.container.setAttribute('aria-busy', 'false');
    }
  }

  private addMention(mention: FormulaMention, generation: number): void {
    const item = this.list.createEl('li');
    const button = this.button(item, ''); button.className = 'reflo-formula-mention';
    button.dataset.path = mention.path; button.dataset.from = String(mention.from); button.dataset.to = String(mention.to);
    const name = mention.path.split('/').at(-1)!.replace(/\.md$/i, '');
    const location = t(`${name} · 第 ${mention.line + 1} 行`, `${name} · Line ${mention.line + 1}`);
    button.createSpan({ cls: 'reflo-formula-mention-location', text: location });
    button.createSpan({ cls: 'reflo-formula-mention-excerpt', text: mention.excerpt });
    button.setAttribute('aria-label', `${location} · ${mention.excerpt}`);
    button.addEventListener('click', () => { void this.followMention(mention, generation, false); }, { signal: this.rows.signal });
    const jump = iconButton(item, 'arrow-up-right', t('跳到引用处', 'Jump to citation'), () => {
      if (!this.rows.signal.aborted) void this.followMention(mention, generation, true);
    });
    jump.addClass('reflo-mention-jump');
  }

  private async followMention(mention: FormulaMention, generation: number, jump: boolean): Promise<void> {
    if (this.disposed || generation !== this.generation) return;
    const buttons = [...this.list.querySelectorAll<HTMLButtonElement>('button')];
    for (const row of buttons) row.disabled = true;
    try {
      const followed = await (jump ? this.host.followMention(mention) : this.host.previewMention(mention));
      if (!followed && !this.disposed && generation === this.generation) this.status.textContent = t('引用位置已变化，请刷新后再试。', 'The citation changed. Refresh and try again.');
    } catch {
      if (!this.disposed && generation === this.generation) this.status.textContent = t('暂时无法跳到该引用，请刷新后再试。', 'Unable to open the citation. Refresh and try again.');
    } finally {
      if (!this.disposed && generation === this.generation) for (const row of buttons) row.disabled = false;
    }
  }

  destroy(): void {
    if (this.disposed) return;
    this.disposed = true; this.generation++; this.request?.abort(); this.rows.abort(); this.abort.abort();
    this.container.replaceChildren(); this.container.classList.remove('reflo-formula-mentions');
    this.container.removeAttribute('aria-busy'); this.container.hidden = true;
  }
}
