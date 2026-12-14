import { isRecord } from './saved-data';

type Landmark = [offset: number, hash: number];

/** Zero-based Markdown coordinates. Store small matching hints, never a copy
 * of the paragraph. The hashes are for relocation, not security. */
export interface ReadingAnchor {
  line: number;
  ch: number;
  size: number;
  hash: number;
  near: Landmark[];
  repeated?: true;
  heading?: Landmark;
  sample?: number;
}

const WINDOW = 24, BASE = 16777619;
let factor = 1;
for (let i = 1; i < WINDOW; i++) factor = Math.imul(factor, BASE);

function hash(text: string, start = 0, end = text.length): number {
  let value = 0;
  for (let i = start; i < end; i++) value = Math.imul(value, BASE) + text.charCodeAt(i) + 1;
  return value >>> 0;
}

function bound(value: number, max: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.min(Math.trunc(value), max)) : 0;
}

function column(text: string, value: number): number {
  const ch = bound(value, text.length);
  return ch > 0 && ch < text.length && /[\uD800-\uDBFF]/.test(text[ch - 1]) && /[\uDC00-\uDFFF]/.test(text[ch]) ? ch - 1 : ch;
}

function isHeading(lines: string[], line: number): boolean {
  // Only a tie breaker. Don't parse the whole Markdown syntax tree on mobile.
  return /^ {0,3}#{1,6}(?:[ \t]|$)/.test(lines[line]) ||
    (/^ {0,3}(?:=+|-+)[ \t]*$/.test(lines[line + 1] ?? '') && lines[line].trim() !== '');
}

const sampleStart = (size: number, ch: number) => bound(ch - WINDOW / 2, size - WINDOW);

export function makeReadingAnchor(source: string, line: number, ch = 0): ReadingAnchor {
  const lines = source.split(/\r\n?|\n/);
  line = bound(line, lines.length - 1);
  const text = lines[line], size = text.length;
  ch = column(text, ch);
  const anchor: ReadingAnchor = { line, ch, size, hash: hash(text), near: [] };
  if (lines.indexOf(text) !== line || lines.lastIndexOf(text) !== line) anchor.repeated = true;
  for (const step of [-1, 1]) {
    let found = 0;
    for (let i = line + step; i >= 0 && i < lines.length && found < 2; i += step) {
      if (!lines[i].trim()) continue;
      anchor.near.push([i - line, hash(lines[i])]);
      found++;
    }
  }
  for (let i = line; i >= 0; i--) {
    if (isHeading(lines, i)) { anchor.heading = [i - line, hash(lines[i])]; break; }
  }
  if (size > WINDOW) {
    const start = sampleStart(size, ch);
    anchor.sample = hash(text, start, start + WINDOW);
  }
  return anchor;
}

const uint = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 0xffffffff;

function landmark(value: unknown): value is Landmark {
  return Array.isArray(value) && value.length === 2 && typeof value[0] === 'number' &&
    uint(Math.abs(value[0])) && uint(value[1]);
}

/** Rebuild a bounded record from unknown, potentially synced JSON. */
export function parseReadingAnchor(raw: unknown): ReadingAnchor | undefined {
  if (!isRecord(raw)) return;
  const { line, ch, size, hash, near, heading, sample } = raw;
  if (!uint(line) || !uint(ch) || !uint(size) || ch > size || !uint(hash) ||
    !Array.isArray(near) || near.length > 4) return;
  const result: ReadingAnchor = { line, ch, size, hash, near: [] };
  if (raw.repeated !== undefined) {
    if (raw.repeated !== true) return;
    result.repeated = true;
  }
  for (const pair of near) {
    if (!landmark(pair) || !pair[0] || pair[0] < -line) return;
    result.near.push([pair[0], pair[1]]);
  }
  if (heading !== undefined) {
    if (!landmark(heading) || heading[0] > 0 || heading[0] < -line) return;
    result.heading = [heading[0], heading[1]];
  }
  if (size > WINDOW) {
    if (!uint(sample)) return;
    result.sample = sample;
  } else if (sample !== undefined) return;
  return result;
}

/** Rolling hash of the text around the original column. Handles a paragraph
 * getting split or prefixed without hashing a substring at every character. */
function sampleColumn(text: string, anchor: ReadingAnchor): number | undefined {
  if (anchor.sample === undefined || text.length < WINDOW) return;
  const start = sampleStart(anchor.size, anchor.ch);
  let value = hash(text, 0, WINDOW), best: number | undefined;
  for (let i = 0; ; i++) {
    if (value === anchor.sample && (best === undefined || Math.abs(i - start) < Math.abs(best - start))) best = i;
    if (i + WINDOW === text.length) break;
    value = (Math.imul(value - Math.imul(text.charCodeAt(i) + 1, factor), BASE)
      + text.charCodeAt(i + WINDOW) + 1) >>> 0;
  }
  if (best !== undefined) return best + anchor.ch - start;
}

export function resolveReadingAnchor(source: string, anchor: ReadingAnchor): {
  line: number; ch: number; approximate: boolean;
} {
  const lines = source.split(/\r\n?|\n/);
  // Most resumes have the same local content. Avoid hashing the whole note
  // when the original coordinates and all recorded landmarks still agree.
  const saved = lines[anchor.line];
  const unchanged = ([offset, expected]: Landmark) => {
    const text = lines[anchor.line + offset];
    return text !== undefined && hash(text) === expected;
  };
  if (saved?.length === anchor.size && hash(saved) === anchor.hash &&
    (!anchor.heading || unchanged(anchor.heading)) && anchor.near.every(unchanged)) {
    return { line: anchor.line, ch: column(saved, anchor.ch), approximate: false };
  }
  const hashes = new Uint32Array(lines.length);
  for (let i = 0; i < lines.length; i++) hashes[i] = hash(lines[i]);
  let line = bound(anchor.line, lines.length - 1), ch = anchor.ch, score = 0, heading = -1;
  let exact = false, tied = false;
  for (let i = 0; i < lines.length; i++) {
    if (anchor.heading && isHeading(lines, i)) heading = i;
    const same = hashes[i] === anchor.hash && lines[i].length === anchor.size;
    const sample = same ? undefined : sampleColumn(lines[i], anchor);
    // A unique line outweighs all the context hints combined. For repeated
    // sentences, two matching neighbors beat an unrelated copy elsewhere.
    let points = same ? (anchor.repeated ? 5 : 20) : 0;
    if (sample !== undefined) points = anchor.repeated ? 3 : 14;
    if (anchor.heading && heading >= 0 && hashes[heading] === anchor.heading[1]) {
      points += heading - i === anchor.heading[0] ? 6 : 5;
    }
    for (const [offset, nearby] of anchor.near) {
      if (hashes[i + offset] === nearby) points += Math.abs(offset) <= 2 ? 3 : 2;
    }
    if (!points || points < score) continue;
    tied = points === score;
    if (tied && Math.abs(i - anchor.line) >= Math.abs(line - anchor.line)) continue;
    score = points; line = i; ch = sample ?? anchor.ch; exact = same;
  }
  return { line, ch: column(lines[line], ch),
    approximate: !exact || (tied && line !== anchor.line) || (anchor.repeated === true && score <= 5) };
}
