import { MarkdownView, Notice } from 'obsidian';
import { t } from '../i18n';
import type ReferenceBuoysPlugin from '../main';
import { isDOMElement } from './document-dom';
import { mathText } from './previews';

// Only the literal number is interactive. In particular, clicking elsewhere
// on rendered math must still enter source editing in Live Preview.
const labelSelector = '.reflo-caption-label[data-reflo-key], mjx-labels mjx-mtd, .mjx-label mjx-mtd, mjx-mlabeledtr > mjx-mtd:first-child';

export function attachTargetMentions(host: ReferenceBuoysPlugin, doc: Document, signal: AbortSignal): void {
  let request = 0;
  const locate = (event: MouseEvent) => {
    if (event.button || event.ctrlKey || event.altKey || event.shiftKey || event.metaKey || event.detail > 1
      || !isDOMElement(event.target)) return;
    const label = event.target.closest<HTMLElement>(labelSelector);
    if (!label || label.closest('.reflo-preview, .internal-embed, .reflo-caption-label.is-invalid, a, button, code, pre')) return;
    if (label.matches('mjx-mlabeledtr > mjx-mtd:first-child')
      && label.closest('mjx-mtable')?.querySelector(':scope > mjx-labels, :scope > .mjx-label')) return;
    const leaf = host.app.workspace.getLeavesOfType('markdown')
      .find(candidate => candidate.view instanceof MarkdownView && candidate.view.contentEl.contains(label));
    if (!(leaf?.view instanceof MarkdownView) || !leaf.view.file) return;
    const view = leaf.view, path = leaf.view.file.path;
    const number = label.dataset.refloKey ? '' : mathText(label).replace(/\s/g, '');
    if (!number && !label.dataset.refloKey) return;
    return { view, path, label, number };
  };
  const options = { capture: true, signal };
  // Keep CodeMirror from expanding the source and detaching the label before
  // click. Preserve scrolling and native gestures for non-mouse pointers.
  for (const type of ['pointerdown', 'mousedown'] as const) doc.addEventListener(type, event => {
    request++;
    if (!locate(event)) return;
    event.stopPropagation();
    if (type === 'mousedown') event.preventDefault();
  }, options);
  doc.addEventListener('click', event => {
    const found = locate(event);
    if (!found || !doc.getSelection()?.isCollapsed) return;
    event.stopPropagation(); event.preventDefault();
    const { label, number, path, view } = found;
    const generation = ++request;
    const key = label.dataset.refloKey;
    const cm = label.closest('.cm-editor') ? host.cmForView(view) : undefined;
    void host.getIndex(path).then(index => {
      if (!index || signal.aborted || generation !== request || !label.isConnected || path !== view.file?.path) return;
      const matches = key ? index.byKey.get(key) ?? [] : index.targets.filter(target => {
        if (target.kind !== 'equation') return false;
        const value = target.label.replace(/\s/g, '');
        return number === value || number === `(${value})` || number === `（${value}）`;
      });
      if (!matches.length || matches.some(item => item.key !== matches[0].key)) return;
      let position: number | undefined;
      if (cm) {
        try { position = cm.posAtDOM(label); } catch { /* Unmapped widget in a view transition. */ }
      }
      const exact = matches.length === 1 ? matches[0]
        : matches.find(target => position !== undefined && position >= target.from && position <= target.to);
      const from = exact?.definition?.from ?? exact?.focus.from ?? position ?? 0;
      const to = exact?.definition?.to ?? exact?.focus.to ?? from;
      const origin = { path, view, cm, from, to };
      if (exact) return host.previews.showMentions(label, exact, path, origin);
      // Never silently choose the first of several same-number targets.
      return host.previews.open(label, matches[0], origin);
    }).catch(() => {
      if (!signal.aborted && generation === request && label.isConnected) {
        new Notice(t('暂时无法打开引用处，请重试。', 'Could not open citations. Please try again.'));
      }
    });
  }, options);
}
