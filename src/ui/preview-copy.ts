import { previewSource } from './preview-source';
import { createDetachedEl } from './document-dom';

const atomSelector = '.reflo-copy-math, .reflo-copy-reference';
const structure = new Set<keyof HTMLElementTagNameMap>(['p', 'div', 'section', 'article', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'blockquote', 'pre', 'code', 'br', 'ul', 'ol', 'li', 'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td', 'caption', 'dl', 'dt', 'dd']);
const isStructure = (tag: string): tag is keyof HTMLElementTagNameMap => structure.has(tag as keyof HTMLElementTagNameMap);

/** A caret at the very end/start of a token can be represented inside its
 * last/first text node even though the selection covers only adjacent prose. */
function atTokenEdge(atom: Element, node: Node, offset: number, end: boolean): boolean {
  if (!atom.contains(node)) return false;
  const length = node.nodeType === Node.TEXT_NODE ? (node as Text).length : node.childNodes.length;
  if (offset !== (end ? length : 0)) return false;
  while (node !== atom) {
    if (end ? node.nextSibling : node.previousSibling) return false;
    node = node.parentNode!;
  }
  return true;
}

/** Keep native copying for ordinary text. For mixed content, project the actual
 * selected range to inert text and layout elements, substituting original tokens.
 * No MathJax glyphs, application controls, embedded media or live IDs are cloned. */
export function previewCopyText(range: Range, viewport: HTMLElement): string | undefined {
  if (range.collapsed || !viewport.contains(range.commonAncestorContainer)) return;
  const common = range.commonAncestorContainer;
  const element = common.nodeType === Node.ELEMENT_NODE ? common as Element : common.parentElement;
  if (!element) return;
  const enclosing = element.closest(atomSelector);
  if (!enclosing && !Array.from(element.querySelectorAll(atomSelector)).some(atom => range.intersectsNode(atom))) return;
  const doc = viewport.ownerDocument;
  const output = createDetachedEl(doc, 'div', { cls: 'reflo-copy-projection', attr: { 'aria-hidden': 'true' } });
  let replaced = false;
  const append = (node: Node, parent: HTMLElement): void => {
    if (!range.intersectsNode(node)) return;
    if (node.nodeType === Node.TEXT_NODE) {
      const text = node.nodeValue ?? '';
      parent.append(text.slice(node === range.startContainer ? range.startOffset : 0,
        node === range.endContainer ? range.endOffset : text.length));
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const el = node as Element;
    const style = doc.defaultView?.getComputedStyle(el);
    if (el.hasAttribute('hidden') || style?.display === 'none' || style?.visibility === 'hidden') return;
    const source = previewSource(el);
    if (source) {
      if (atTokenEdge(el, range.startContainer, range.startOffset, true)
        || atTokenEdge(el, range.endContainer, range.endOffset, false)) return;
      const display = source.kind === 'math' && source.raw.startsWith('$$');
      const token = createDetachedEl(doc, display ? 'div' : 'span', { cls: 'reflo-copy-token' });
      token.textContent = source.raw;
      parent.appendChild(token);
      replaced = true;
      return;
    }
    if (el.matches('mjx-assistive-mml, script, style, template, button, input, textarea, select, .reflo-preview-header, .reflo-preview-footer')) return;
    const tag = el.localName;
    const copy = createDetachedEl(doc, isStructure(tag) ? tag : 'span');
    parent.appendChild(copy);
    for (const child of el.childNodes) append(child, copy);
    // Keep literal examples literal when pasted alongside live formulas/refs.
    if (tag === 'pre' || (tag === 'code' && !el.closest('pre'))) {
      const literal = copy.textContent ?? '';
      let length = tag === 'pre' ? 3 : 1;
      for (const run of literal.matchAll(/`+/g)) length = Math.max(length, run[0].length + 1);
      const fence = '`'.repeat(length);
      if (tag === 'pre') {
        copy.textContent = fence + '\n' + literal + (literal.endsWith('\n') ? '' : '\n') + fence;
      } else {
        const pad = /^`|`$/.test(literal) || (/^ .* $/s.test(literal) && /\S/.test(literal)) ? ' ' : '';
        copy.textContent = fence + pad + literal + pad + fence;
      }
    }
  };
  append(enclosing ?? common, output);
  if (!replaced) return;
  // innerText uses Chromium's paragraph, line-break and table-cell separators.
  doc.body.appendChild(output);
  try { return output.innerText; }
  finally { output.remove(); }
}
