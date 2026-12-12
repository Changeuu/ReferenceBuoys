import { t } from '../i18n';
import { Notice, type App } from 'obsidian';
import { indexDocument, parseReference } from '../core/parser';
import { referenceSource } from '../core/model';
import { numberedReferencePath } from '../folder-references';
import { bindOutlineKeys } from './outline-keys';
import { previewSource, type PreviewSourceBinding } from './preview-source';
import { createDetachedEl } from './document-dom';

export interface FormulaReferenceCopyOptions {
  /** The note containing the rendered formula, not the note containing its link. */
  sourcePath: () => string;
  /** Read at activation time: a pinned preview may outlive the active note. */
  destinationPath: () => string;
  app?: App;
  notify?: (message: string) => void;
}
interface CopyBinding {
  math: HTMLElement;
  cell: HTMLElement;
  button: HTMLButtonElement;
  label: string;
  abort: AbortController;
  timer?: number;
  copying: boolean;
}
export type FormulaReferenceResult = { source: string } | { reason: string };

/** Generate only syntax that resolves back to this exact note and equation. */
export function formulaReferenceSource(label: string, sourcePath: string, destinationPath: string): FormulaReferenceResult {
  if (!/\.md$/i.test(sourcePath) || !/\.md$/i.test(destinationPath)) {
    return { reason: t('请先打开要粘贴引用的 Markdown 笔记。', 'Open the Markdown note where you want to paste the reference.') };
  }
  const folder = (path: string) => path.slice(0, path.lastIndexOf('/') + 1);
  if (folder(sourcePath) !== folder(destinationPath)) {
    return { reason: t('当前笔记与公式不在同一文件夹，现有编号引用暂不支持跨目录。', 'The active note and the equation must be in the same folder.') };
  }
  let noteName: string | undefined;
  if (sourcePath !== destinationPath) {
    const filename = sourcePath.slice(sourcePath.lastIndexOf('/') + 1);
    noteName = filename.replace(/\.md$/i, '');
    // A note named Chapter.md.md needs its full filename to avoid resolving
    // Chapter.md instead. Never shorten a filename at the cost of its target.
    if (numberedReferencePath(destinationPath, noteName) !== sourcePath) noteName = filename;
  }
  const source = referenceSource({ kind: 'equation', label, noteName });
  const parsed = parseReference(source);
  if (!parsed || parsed.kind !== 'equation' || parsed.label !== label || parsed.definition
    || numberedReferencePath(destinationPath, parsed.noteName) !== sourcePath) {
    return { reason: t('这个编号或笔记名无法用现有编号引用语法表示。', 'This label or note name cannot be used in a numbered reference.') };
  }
  return { source };
}

/** One controller per preview. It also covers context pages loaded later.
 * Controls are attached only to actual rendered tag cells whose original
 * formula source is known; equation bodies and automatic numbers are ignored. */
export function attachFormulaReferenceCopy(root: HTMLElement, options: FormulaReferenceCopyOptions,
  signal: AbortSignal): () => void {
  const doc = root.ownerDocument, win = doc.defaultView;
  if (!win || signal.aborted) return () => {};
  const bindings = new Map<HTMLElement, CopyBinding>();
  const decoratedMath = new Set<HTMLElement>();
  const labels = new WeakMap<PreviewSourceBinding, string[]>();
  const abort = new AbortController();
  let disposed = false, queued = false;
  let positionFrame: number | undefined;
  const position = (binding: CopyBinding) => {
    const math = binding.math.getBoundingClientRect(), tag = binding.cell.getBoundingClientRect();
    // The CHTML tree is aria-hidden when assistive MathML is enabled. Keep
    // the real HTML button beside that tree, positioned against its tag cell.
    binding.button.setCssStyles({ left: `${tag.right - math.left + binding.math.scrollLeft - binding.math.clientLeft + 3}px` });
    binding.button.setCssStyles({ top: `${tag.top + tag.height / 2 - math.top + binding.math.scrollTop - binding.math.clientTop}px` });
  };
  const schedulePositions = () => {
    if (disposed || positionFrame !== undefined) return;
    positionFrame = win.requestAnimationFrame(() => {
      positionFrame = undefined;
      for (const binding of bindings.values()) position(binding);
    });
  };
  const resize = win.ResizeObserver ? new win.ResizeObserver(schedulePositions) : undefined;
  const notify = options.notify ?? ((message: string) => { new Notice(message); });
  const remove = (binding: CopyBinding) => {
    binding.abort.abort();
    resize?.unobserve(binding.cell);
    if (binding.timer !== undefined) win.clearTimeout(binding.timer);
    binding.button.remove(); binding.cell.classList.remove('reflo-formula-copy-cell');
    bindings.delete(binding.cell);
  };
  const copy = async (binding: CopyBinding) => {
    if (disposed || binding.copying || !root.contains(binding.button)) return;
    // Revalidate after edits/re-rendering, even before the observer runs.
    const source = previewSource(binding.math);
    if (!source || source.kind !== 'math' || !sourceLabels(source).includes(binding.label)
      || matchedLabel(binding.cell, sourceLabels(source)) !== binding.label) return;
    const result = formulaReferenceSource(binding.label, options.sourcePath(), options.destinationPath());
    if ('reason' in result) { notify(result.reason); return; }
    binding.copying = true;
    try {
      await writeText(doc, result.source);
      if (disposed || !root.contains(binding.button)) return;
      binding.button.classList.add('is-copied');
      if (binding.timer !== undefined) win.clearTimeout(binding.timer);
      binding.timer = win.setTimeout(() => binding.button.classList.remove('is-copied'), 1100);
      notify(`${t('已复制', 'Copied')} ${result.source}`);
    } catch {
      if (!disposed) notify(t('复制失败，请重试。', 'Copy failed. Try again.'));
    } finally { binding.copying = false; }
  };
  const sourceLabels = (source: PreviewSourceBinding): string[] => {
    let cached = labels.get(source);
    if (!cached) {
      cached = [...new Set(indexDocument(source.raw).targets
        .filter(target => target.kind === 'equation').map(target => target.label))];
      labels.set(source, cached);
    }
    return cached;
  };
  const refresh = () => {
    queued = false;
    if (disposed) return;
    const present = new Set<HTMLElement>();
    const presentMath = new Set<HTMLElement>();
    const maths = [...root.querySelectorAll<HTMLElement>('mjx-container.reflo-copy-math')];
    for (const math of maths) {
      if (math.closest('.internal-embed, code, pre') || math.querySelector('mjx-merror, [data-mjx-error]')) continue;
      const source = previewSource(math);
      if (!source || source.kind !== 'math') continue;
      const validLabels = sourceLabels(source);
      if (!validLabels.length) continue;
      for (const cell of tagCells(math)) {
        const label = matchedLabel(cell, validLabels);
        if (label === undefined) continue;
        present.add(cell);
        presentMath.add(math);
        const previous = bindings.get(cell);
        if (previous?.math === math && previous.label === label && math.contains(previous.button)) continue;
        if (previous) remove(previous);
        const button = createDetachedEl(doc, 'button');
        button.type = 'button'; button.className = 'reflo-formula-reference-copy';
        button.setAttribute('aria-label', `${t('复制公式引用：', 'Copy equation reference: ')}${label}`);
        button.dataset.label = label;
        button.draggable = false;
        const binding: CopyBinding = { math, cell, button, label, abort: new AbortController(), copying: false };
        bindings.set(cell, binding);
        const events = { signal: binding.abort.signal };
        // Keep this control separate from formula selection and nested links.
        for (const type of ['pointerdown', 'mousedown', 'pointerover', 'mouseover'] as const) {
          button.addEventListener(type, event => event.stopPropagation(), events);
        }
        button.addEventListener('click', event => {
          event.preventDefault(); event.stopPropagation();
          if (event.button === 0) void copy(binding);
        }, events);
        for (const type of ['auxclick', 'dragstart'] as const) {
          button.addEventListener(type, event => { event.preventDefault(); event.stopPropagation(); }, events);
        }
        button.addEventListener('keydown', event => {
          if (event.key !== 'Enter' && event.key !== ' ') return;
          event.preventDefault(); event.stopPropagation();
          if (!event.repeat) void copy(binding);
        }, events);
        if (options.app) bindOutlineKeys(options.app, button, binding.abort.signal, () => { void copy(binding); });
        cell.classList.add('reflo-formula-copy-cell');
        // Do not append into mjx-math: its aria-hidden attribute hides all
        // descendants from accessibility APIs, including an HTML button.
        math.appendChild(button);
        resize?.observe(cell);
      }
    }
    for (const binding of bindings.values()) if (!present.has(binding.cell)) remove(binding);
    for (const math of decoratedMath) if (!presentMath.has(math)) {
      math.classList.remove('reflo-has-copy-tags'); decoratedMath.delete(math); resize?.unobserve(math);
    }
    for (const math of presentMath) if (!decoratedMath.has(math)) {
      math.classList.add('reflo-has-copy-tags'); decoratedMath.add(math);
      resize?.observe(math);
    }
    for (const binding of bindings.values()) position(binding);
  };
  const schedule = () => {
    if (disposed || queued) return;
    queued = true; queueMicrotask(refresh);
  };
  const observer = new win.MutationObserver(records => {
    if (records.some(record => {
      if (record.type === 'attributes') return (record.target as Element).localName === 'mjx-container';
      if (record.type === 'characterData') return !record.target.parentElement?.closest('.reflo-formula-reference-copy');
      if ((record.target as Element).closest?.('.reflo-formula-reference-copy')) return false;
      return [...record.addedNodes, ...record.removedNodes].some(node =>
        node.nodeType !== 1 || !(node as Element).classList.contains('reflo-formula-reference-copy'));
    })) schedule();
  });
  observer.observe(root, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['class'] });
  root.addEventListener('reflo-preview-source-bound', schedule, { signal: abort.signal });
  root.addEventListener('scroll', schedulePositions, { capture: true, passive: true, signal: abort.signal });
  win.addEventListener('resize', schedulePositions, { signal: abort.signal });
  const dispose = () => {
    if (disposed) return;
    disposed = true; observer.disconnect(); resize?.disconnect(); abort.abort();
    if (positionFrame !== undefined) win.cancelAnimationFrame(positionFrame);
    for (const binding of [...bindings.values()]) remove(binding);
    for (const math of decoratedMath) math.classList.remove('reflo-has-copy-tags');
    decoratedMath.clear();
    signal.removeEventListener('abort', dispose);
  };
  signal.addEventListener('abort', dispose, { once: true });
  refresh();
  return dispose;
}

function tagCells(math: HTMLElement): HTMLElement[] {
  const cells = [...math.querySelectorAll<HTMLElement>('mjx-labels mjx-mtd, .mjx-label mjx-mtd')];
  cells.push(...[...math.querySelectorAll<HTMLElement>('mjx-mlabeledtr > mjx-mtd:first-child')]
    .filter(cell => !cell.closest('mjx-mtable')?.querySelector(':scope > mjx-labels, :scope > .mjx-label')));
  return [...new Set(cells)];
}

function matchedLabel(cell: Element, labels: string[]): string | undefined {
  const compact = (text: string) => text.replace(/\s/g, '');
  const visible = compact(renderedTagText(cell));
  if (!visible) return;
  const matches = labels.filter(label => {
    const bare = compact(label);
    return visible === bare || visible === `(${bare})` || visible === `（${bare}）`;
  });
  return matches.length === 1 ? matches[0] : undefined;
}

function renderedTagText(cell: Element): string {
  const glyphs = [...cell.querySelectorAll('mjx-c')];
  if (glyphs.length) return glyphs.map(glyph => {
    const code = [...glyph.classList].map(name => /^mjx-c([0-9a-f]+)$/i.exec(name)?.[1]).find(Boolean)
      ?? glyph.getAttribute('data-c');
    const value = code ? parseInt(code, 16) : NaN;
    return Number.isFinite(value) && value <= 0x10ffff ? String.fromCodePoint(value) : glyph.textContent ?? '';
  }).join('');
  return [...cell.childNodes].filter(node => node.nodeType !== 1
    || !(node as Element).classList.contains('reflo-formula-reference-copy')).map(node => node.textContent ?? '').join('');
}

async function writeText(doc: Document, text: string): Promise<void> {
  try {
    const clipboard = doc.defaultView?.navigator.clipboard;
    if (clipboard?.writeText) { await clipboard.writeText(text); return; }
  } catch { /* Older WebViews can still expose the native copy command. */ }
  const input = createDetachedEl(doc, 'textarea', { cls: 'reflo-clipboard-fallback' });
  input.value = text; input.setAttribute('readonly', ''); input.setAttribute('aria-hidden', 'true');
  const previous = doc.activeElement as HTMLElement | null;
  const selection = doc.getSelection();
  const ranges = selection ? Array.from({ length: selection.rangeCount }, (_, i) => selection.getRangeAt(i).cloneRange()) : [];
  doc.body.appendChild(input);
  try {
    input.focus({ preventScroll: true }); input.select();
    // User-initiated write only. Older Android WebViews can reject the async
    // Clipboard API; Obsidian has no public replacement for this fallback.
    if (!doc.execCommand('copy')) throw new Error('Copy command failed');
  } finally {
    input.remove(); previous?.focus({ preventScroll: true });
    if (selection) { selection.removeAllRanges(); for (const range of ranges) selection.addRange(range); }
  }
}
