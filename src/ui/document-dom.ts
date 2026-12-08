/** Obsidian's factory creates detached elements. Adopt them before rendering so
 * popout previews keep their own document without a temporary live insertion. */
export function createDetachedEl<K extends keyof HTMLElementTagNameMap>(doc: Document, tag: K,
  options?: Omit<DomElementInfo, 'parent' | 'prepend'> | string): HTMLElementTagNameMap[K] {
  return doc.adoptNode(createEl(tag, options));
}

export function createDetachedFragment(doc: Document): DocumentFragment {
  return doc.adoptNode(createFragment(() => undefined));
}

export function isDOMNode(value: unknown): value is Node {
  return Boolean(value && typeof value === 'object' && 'nodeType' in value && typeof value.nodeType === 'number'
    && 'instanceOf' in value && typeof value.instanceOf === 'function');
}

export function isDOMElement(value: unknown): value is Element {
  return isDOMNode(value) && value.instanceOf(Element);
}
