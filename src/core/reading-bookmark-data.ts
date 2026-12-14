import { parseReadingAnchor, type ReadingAnchor } from './reading-anchor';

/** Each note owns its own stable color slots. A slot is independent of line order. */
export type BookmarkRecords = Map<string, Map<number, ReadingAnchor>>;

export function nextBookmarkId(marks: ReadonlyMap<number, ReadingAnchor>): number {
  let id = 0;
  while (marks.has(id)) id++;
  return id;
}

function pair(value: unknown): value is [unknown, unknown] {
  return Array.isArray(value) && value.length === 2;
}

function validId(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

/** 2.0.3 saved a single anchor per path. Upgrade it in memory only, so
 * opening a note never writes to the device's storage. */
export function loadRecords(raw: unknown): BookmarkRecords {
  const records: BookmarkRecords = new Map();
  if (!Array.isArray(raw)) return records;
  for (const entry of raw as unknown[]) {
    if (!pair(entry)) continue;
    const [path, data] = entry;
    if (typeof path !== 'string' || !path.toLowerCase().endsWith('.md')) continue;
    const marks = records.get(path) ?? new Map<number, ReadingAnchor>();
    const slots: unknown[] = Array.isArray(data) ? data : [[0, data]];
    for (const slot of slots) {
      if (!pair(slot)) continue;
      const [id, value] = slot;
      if (!validId(id) || marks.has(id)) continue;
      const anchor = parseReadingAnchor(value);
      if (anchor) marks.set(id, anchor);
    }
    if (marks.size) records.set(path, marks);
  }
  return records;
}

export function serializeRecords(records: BookmarkRecords): unknown {
  const result: [string, [number, ReadingAnchor][]][] = [];
  for (const [path, marks] of records) {
    const slots: [number, ReadingAnchor][] = [];
    for (const [id, mark] of marks) {
      // Store only the numeric relocation hints, even if the caller has
      // attached transient display data to the in-memory anchor.
      const anchor = parseReadingAnchor(mark);
      if (validId(id) && anchor) slots.push([id, anchor]);
    }
    if (slots.length) result.push([path, slots]);
  }
  return result.length ? result : null;
}
