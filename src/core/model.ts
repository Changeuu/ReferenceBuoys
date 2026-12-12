import type { HeadingReference, HeadingTarget } from './headings';
import { t } from '../i18n';
export type TargetKind = 'equation' | 'figure' | 'table' | 'addon' | 'definition' | 'theorem';
export const typedKinds = { fig: 'figure', tab: 'table', add: 'addon', def: 'definition', thm: 'theorem' } as const;
export interface Span { from: number; to: number }
export interface Reference extends Span {
  kind: TargetKind;
  label: string;
  key: string;
  definition: boolean;
  /** Exact filename in the current note's folder, optionally including .md. */
  noteName?: string;
}
export interface Target extends Span {
  kind: TargetKind;
  label: string;
  key: string;
  line: number;
  focus: Span;
  markdown: string;
  math?: string;
  tagIndex?: number;
  tagCount?: number;
  heading: string;
  caption: string;
  definition?: Span;
  labelRange?: Span;
}
export interface DocumentIndex {
  source: string;
  references: Reference[];
  targets: Target[];
  byKey: Map<string, Target[]>;
  excluded: Span[];
  headingLinks: HeadingReference[];
  headings: HeadingTarget[];
}
export const kindName: Record<TargetKind, string> = {
  get equation() { return t('式', 'Eq.'); },
  get figure() { return t('图', 'Fig.'); },
  get table() { return t('表', 'Table'); },
  get addon() { return t('附', 'Note'); },
  get definition() { return t('定义', 'Def.'); },
  get theorem() { return t('定理', 'Theorem'); }
};
export function targetKey(kind: TargetKind, label: string): string {
  return `${kind}\u0000${label}`;
}
export function displayName(item: { kind: TargetKind | 'heading'; label: string }): string {
  if (item.kind === 'heading') return item.label;
  return `${kindName[item.kind]} ${item.label}`;
}
export function displayReference(item: { kind: TargetKind; label: string; definition?: boolean }): string {
  const name = displayName(item);
  return item.definition ? name : t(`（${name}）`, `(${name})`);
}
export function validReferenceNoteName(name: string): boolean {
  // This is a filename, never an Obsidian linkpath or a directory. Preserve
  // internal spaces and case; don't silently turn an invalid name into another.
  return Boolean(name) && name.length <= 255 && name === name.trim()
    && name !== '.' && name !== '..' && !/[. ]$/.test(name)
    && !/[<>:"/\\|?*{}]/.test(name)
    && ![...name].some(char => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127);
}
export function referenceSource(item: Pick<Reference, 'kind' | 'label' | 'noteName'>): string {
  const prefix = Object.entries(typedKinds).find(([, kind]) => kind === item.kind)?.[0] ?? '';
  return `@${prefix}${item.noteName === undefined ? '' : `{${item.noteName}}`}{${item.label}}`;
}
