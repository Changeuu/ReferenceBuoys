import { t } from '../i18n';
import { setIcon } from 'obsidian';
import { clamp } from './dom';

interface Size { width: number; height: number }
interface Position { left: number; top: number }

/** Each comparison window owns its size. Maximizing and rotating the device
 * only constrain the displayed rectangle, so restoring recovers the user's size. */
export class MobilePreviewLayout {
  expanded = false;
  private manual?: Size;
  private pinnedAt?: Position;

  constructor(private el: HTMLElement, private button: HTMLButtonElement, private pen: boolean, signal: AbortSignal) {
    const win = el.ownerDocument.defaultView!;
    button.addClass('reflo-mobile-resize');
    button.setAttribute('aria-description', t('向右或向上拖动可调节宽高', 'Drag right or up to resize'));
    this.bindResize(signal);
    const reposition = () => this.position();
    win.addEventListener('resize', reposition, { signal });
    win.visualViewport?.addEventListener('resize', reposition, { signal });
    win.visualViewport?.addEventListener('scroll', reposition, { signal });
    // MathJax fonts and images can settle after the initial render.
    const observer = new win.ResizeObserver(reposition);
    observer.observe(el);
    signal.addEventListener('abort', () => observer.disconnect(), { once: true });
  }

  moveTo(left: number, top: number): void {
    this.pinnedAt = { left, top };
    this.position();
  }

  toggleExpanded(): void { this.setExpanded(!this.expanded); }

  setExpanded(expanded: boolean): void {
    if (expanded === this.expanded) return;
    this.expanded = expanded;
    this.el.classList.toggle('is-expanded', expanded);
    this.button.setAttribute('aria-label', expanded ? t('还原大小', 'Restore size') : t('放大预览', 'Expand preview'));
    setIcon(this.button, expanded ? 'minimize-2' : 'maximize-2');
    this.position();
  }

  position(): void {
    const win = this.el.ownerDocument.defaultView!, viewport = win.visualViewport;
    const width = viewport?.width ?? win.innerWidth, height = viewport?.height ?? win.innerHeight;
    const left = viewport?.offsetLeft ?? 0, top = viewport?.offsetTop ?? 0;
    const maxWidth = Math.max(0, width - 16);
    const maxHeight = Math.max(0, height - 76);
    const preferred = this.pen ? clamp(width * .45, 360, 560) : 560;
    const autoWidth = width < 600 ? maxWidth : preferred;
    const limit = this.expanded || this.manual ? maxHeight : Math.min(maxHeight, Math.max(200, height * .62));
    const manual = this.expanded ? undefined : this.manual;
    this.el.classList.toggle('is-sized', Boolean(manual));
    this.el.classList.toggle('is-positioned', Boolean(this.pinnedAt));
    this.el.setCssProps({
      '--reflo-mobile-bottom': `${Math.max(0, win.innerHeight - top - height) + 60}px`,
      '--reflo-mobile-width': `${manual?.width ?? autoWidth}px`,
      '--reflo-mobile-height': `${manual?.height ?? maxHeight}px`,
      '--reflo-mobile-max-width': `${maxWidth}px`,
      '--reflo-mobile-max-height': `${limit}px`
    });
    const rect = this.el.getBoundingClientRect();
    const x = this.pinnedAt ? clamp(this.pinnedAt.left, left + 8, left + width - rect.width - 8)
      : left + (width - rect.width) / 2;
    this.el.setCssStyles({ left: `${x}px` });
    if (this.pinnedAt) {
      const y = clamp(this.pinnedAt.top, top + 8, top + height - rect.height - 68);
      this.el.setCssStyles({ top: `${y}px` });
    }
  }

  private bindResize(signal: AbortSignal): void {
    const button = this.button;
    let drag: { id: number; x: number; y: number; rect: DOMRect } | undefined;
    let moved = false;
    button.addEventListener('pointerdown', event => {
      if (!event.isPrimary || event.button !== 0) return;
      moved = false;
      drag = { id: event.pointerId, x: event.clientX, y: event.clientY, rect: this.el.getBoundingClientRect() };
      button.setPointerCapture(event.pointerId);
    }, { signal });
    button.addEventListener('pointermove', event => {
      if (!drag || drag.id !== event.pointerId) return;
      const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
      if (!moved && Math.hypot(dx, dy) <= 8) return;
      moved = true;
      const win = this.el.ownerDocument.defaultView!, viewport = win.visualViewport;
      const maxWidth = (viewport?.width ?? win.innerWidth) - 16;
      const maxHeight = (viewport?.height ?? win.innerHeight) - 76;
      // Docked cards grow symmetrically. Floating cards keep the lower left
      // corner in place while the upper right follows the finger.
      const width = clamp(drag.rect.width + dx * (this.pinnedAt ? 1 : 2), 280, maxWidth);
      const height = clamp(drag.rect.height - dy, 168, maxHeight);
      this.manual = { width, height };
      if (this.pinnedAt) this.pinnedAt = { left: drag.rect.left, top: drag.rect.bottom - height };
      if (this.expanded) this.setExpanded(false);
      else this.position();
    }, { signal });
    const stop = (event: PointerEvent) => { if (drag?.id === event.pointerId) drag = undefined; };
    button.addEventListener('pointerup', stop, { signal });
    button.addEventListener('pointercancel', stop, { signal });
    button.addEventListener('lostpointercapture', stop, { signal });
    // Mouse and pen can dispatch a click on release even after a long drag.
    button.addEventListener('click', event => {
      if (moved && event.detail > 0) event.stopImmediatePropagation();
      moved = false;
    }, { capture: true, signal });
  }
}
