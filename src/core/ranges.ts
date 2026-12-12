import type { Span } from './model';

/** Match successive queries in source order, including partially overlapping,
 * nested and unclosed spans. Keep original ranges intact for source copying. */
export function orderedOverlaps(spans: readonly Span[]): (from: number, to: number) => boolean {
  const ordered = spans.some((s, i) => i > 0 && spans[i - 1].from > s.from)
    ? [...spans].sort((a, b) => a.from - b.from) : spans;
  let i = 0;
  return (from, to) => {
    while (i < ordered.length && ordered[i].to <= from) i++;
    return i < ordered.length && ordered[i].from < to;
  };
}
