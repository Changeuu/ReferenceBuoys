import { validReferenceNoteName, type Target } from './core/model';

export interface LocatedTarget { path: string; target: Target }

/** Numbered references resolve only the current note or one explicitly named
 * sibling. No folder enumeration, fallback lookup, or path decoding is needed. */
export function numberedReferencePath(originPath: string, noteName?: string): string | undefined {
  if (noteName === undefined) return originPath;
  if (!validReferenceNoteName(noteName)) return;
  const parent = originPath.slice(0, originPath.lastIndexOf('/') + 1);
  return parent + noteName + (/\.md$/i.test(noteName) ? '' : '.md');
}
