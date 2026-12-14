import { t } from '../i18n';
import { MarkdownView, Menu } from 'obsidian';
import { iconButton } from './dom';
import { ReadingBookmarkTab } from './reading-bookmark';
import type ReferenceBuoysPlugin from '../main';
import type { ReturnPoint } from '../core/anchors';

export class BuoyPanel {
  private root: HTMLElement;
  private readonly bookmark: ReadingBookmarkTab;
  private collapsed = false;
  private previousSignature = '';
  private longPressTimer?: number;
  constructor(private host: ReferenceBuoysPlugin, private view: MarkdownView) {
    view.contentEl.addClass('reflo-view-host');
    this.bookmark = new ReadingBookmarkTab(host, view);
    this.root = view.contentEl.createDiv({ cls: `reflo-buoys${host.isMobile ? ' reflo-mobile-buoys' : ''}`, attr: { 'aria-label': t('本次阅读的返回浮标', 'Return buoys for this session') } });
  }
  repositionBookmarks(): void { this.bookmark.schedule(); }
  render(): void {
    this.bookmark.render();
    const path = this.view.file?.path;
    const points = path ? this.host.returnPoints() : [];
    if (!points.length) { this.cancelLongPress(); this.root.empty(); this.root.hidden = true; this.previousSignature = ''; return; }
    this.root.setAttribute('aria-label', t('本次阅读的返回浮标', 'Return buoys for this session'));
    this.root.hidden = false;
    this.root.dataset.side = this.host.settings.buoySide;
    this.root.classList.toggle('is-collapsed', this.collapsed && !this.host.isMobile);
    const cm = this.host.cmForView(this.view);
    let position = 0;
    try { position = cm?.lineBlockAtHeight(cm.scrollDOM.scrollTop + (this.host.isMobile ? cm.scrollDOM.clientHeight / 2 : 0)).from ?? 0; } catch { /* An inactive pane has no layout yet. */ }
    const signature = `${this.host.settings.language}:${path}:${this.collapsed}:${this.host.settings.buoySide}:${points.map(p => `${p.id}:${p.path}:${p.from}:${p.lost}:${p.heading}:${p.excerpt}:${p.from < position}`).join('|')}`;
    if (signature === this.previousSignature) return;
    this.previousSignature = signature;
    this.cancelLongPress();
    this.root.empty();
    if (this.host.isMobile) { this.renderMobile(points, position); return; }
    const header = this.root.createDiv({ cls: 'reflo-buoys-header' });
    const toggle = header.createEl('button', { cls: 'reflo-buoys-toggle', attr: { 'aria-expanded': String(!this.collapsed) } });
    toggle.setAttribute('aria-label', this.collapsed ? t('展开返回浮标', 'Expand return buoys') : t('折叠返回浮标', 'Collapse return buoys'));
    toggle.createSpan({ text: t('返回', 'Back') });
    toggle.createSpan({ text: String(points.length), cls: 'reflo-count' });
    toggle.createSpan({ text: this.collapsed ? '▸' : '▾', cls: 'reflo-buoys-chevron', attr: { 'aria-hidden': 'true' } });
    toggle.addEventListener('click', () => { this.collapsed = !this.collapsed; this.render(); });
    if (this.collapsed) return;
    const list = this.root.createDiv({ cls: 'reflo-buoys-list' });
    for (const point of [...points].reverse()) {
      const row = list.createDiv({ cls: `reflo-buoy${point.lost ? ' is-lost' : ''}` });
      const button = row.createEl('button', { cls: 'reflo-buoy-go', attr: { title: `${point.path}\n${point.heading}\n${point.excerpt}${point.lost ? t('\n原文已删除，将返回附近位置', '\nOriginal text removed. Return nearby.') : ''}` } });
      button.createSpan({ text: point.path !== path ? '↩' : point.from < position ? '↑' : '↓', cls: 'reflo-buoy-direction', attr: { 'aria-hidden': 'true' } });
      button.createSpan({ text: point.lost ? t('原文已删除 · 返回附近', 'Original text removed · Return nearby') : point.path !== path ? `${noteName(point.path)} · ${point.excerpt}` : point.excerpt, cls: 'reflo-buoy-excerpt' });
      button.setAttribute('aria-label', `${t('返回', 'Return to')} ${point.path} · ${point.heading}${t('：', ': ')}${point.excerpt}`);
      button.addEventListener('click', () => { void this.host.returnTo(point, this.view); });
      iconButton(row, 'x', `${t('移除浮标', 'Remove buoy')} ${point.id}`, () => this.host.removeBuoy(point));
    }
  }

  private renderMobile(points: ReturnPoint[], position: number): void {
    const above = this.root.createDiv({ cls: 'reflo-mobile-buoy-stack', attr: { 'data-edge': 'top' } });
    const below = this.root.createDiv({ cls: 'reflo-mobile-buoy-stack', attr: { 'data-edge': 'bottom' } });
    for (const point of [...points].reverse()) {
      const crossNote = point.path !== this.view.file?.path;
      const up = !crossNote && point.from < position;
      const button = (up ? above : below).createEl('button', {
        cls: `reflo-mobile-buoy${point.lost ? ' is-lost' : ''}`,
        text: `${crossNote ? '↩' : up ? '↑' : '↓'} ${point.id}${point.lost ? ' ·' : ''}`,
        attr: { type: 'button', 'data-buoy-id': String(point.id),
          'aria-label': `${t('返回浮标', 'Return buoy')} ${point.id} · ${noteName(point.path)}${point.lost ? t('，原文已删除，将返回附近位置', '. Original text removed. Return nearby.') : ''}` }
      });
      let start: { x: number; y: number } | undefined;
      let menuShown = false;
      const menu = (x: number, y: number) => {
        this.cancelLongPress();
        if (menuShown || !button.isConnected) return;
        menuShown = true;
        new Menu().addItem(item => item.setTitle(t('移除浮标', 'Remove buoy')).setIcon('x').onClick(() => this.host.removeBuoy(point)))
          .showAtPosition({ x, y });
      };
      button.addEventListener('pointerdown', event => {
        this.cancelLongPress(); menuShown = false;
        if (event.button !== 0) return;
        start = { x: event.clientX, y: event.clientY };
        this.longPressTimer = window.setTimeout(() => { if (start) menu(start.x, start.y); }, 550);
      });
      button.addEventListener('pointermove', event => {
        if (start && Math.hypot(event.clientX - start.x, event.clientY - start.y) > 8) { start = undefined; this.cancelLongPress(); }
      });
      for (const type of ['pointerup', 'pointercancel', 'pointerleave']) button.addEventListener(type, () => { start = undefined; this.cancelLongPress(); });
      button.addEventListener('contextmenu', event => { event.preventDefault(); event.stopPropagation(); menu(event.clientX, event.clientY); });
      button.addEventListener('click', event => {
        event.preventDefault(); event.stopPropagation();
        if (!menuShown) void this.host.returnTo(point, this.view);
      });
    }
  }

  private cancelLongPress(): void {
    if (this.longPressTimer !== undefined) window.clearTimeout(this.longPressTimer);
    this.longPressTimer = undefined;
  }
  destroy(): void { this.bookmark.destroy(); this.cancelLongPress(); this.root.remove(); this.view.contentEl.removeClass('reflo-view-host'); }
}

function noteName(path: string): string { return path.split('/').at(-1)?.replace(/\.md$/, '') ?? path; }
