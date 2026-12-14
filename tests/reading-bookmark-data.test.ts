import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeReadingAnchor } from '../src/core/reading-anchor';
import { loadRecords, nextBookmarkId, serializeRecords } from '../src/core/reading-bookmark-data';

const source = '# 电磁场\n电场的方向\n高斯定理\n磁场的方向';
const first = makeReadingAnchor(source, 1);
const second = makeReadingAnchor(source, 2);
const third = makeReadingAnchor(source, 3);

test('2.0.3 single bookmarks automatically occupy the first slot of each note', () => {
  const legacy = [['光学.md', first], ['电磁学/电磁场.MD', second]];
  const before = JSON.stringify(legacy);
  const records = loadRecords(legacy);
  assert.deepEqual(records.get('光学.md'), new Map([[0, first]]));
  assert.deepEqual(records.get('电磁学/电磁场.MD'), new Map([[0, second]]));
  assert.equal(JSON.stringify(legacy), before);
  assert.equal(nextBookmarkId(records.get('光学.md')!), 1);
  assert.deepEqual(serializeRecords(records), [['光学.md', [[0, first]]], ['电磁学/电磁场.MD', [[0, second]]]]);
});

test('moving, removing and restoring one color leaves all other colors in place', () => {
  const records = loadRecords([['笔记.md', [[0, first], [1, second], [2, third]]], ['其他.md', first]]);
  const marks = records.get('笔记.md')!;
  marks.delete(1);
  marks.set(0, third);
  assert.equal(nextBookmarkId(marks), 1);
  const restored = loadRecords(JSON.parse(JSON.stringify(serializeRecords(records))));
  assert.deepEqual(restored.get('笔记.md'), new Map([[0, third], [2, third]]));
  assert.deepEqual(restored.get('其他.md'), new Map([[0, first]]));
  assert.equal(nextBookmarkId(restored.get('笔记.md')!), 1);
});

test('bad entries and duplicate slots do not replace or discard valid siblings', () => {
  for (const bad of [false, null, 'error', {}, 4]) assert.equal(loadRecords(bad).size, 0);
  const records = loadRecords([
    null, ['bad.txt', first], [5, second], ['empty.md', []], ['bad.md', { line: 10 }],
    ['valid.md', [
      [0, first], [0, second], [-1, third], [1.5, first], ['1', second],
      [Number.MAX_SAFE_INTEGER + 1, second], [NaN, third], [6, null], [6, third], [4], null
    ]],
    ['valid.md', [[2, second]]]
  ]);
  assert.equal(records.size, 1);
  assert.deepEqual(records.get('valid.md'), new Map([[0, first], [6, third], [2, second]]));
});

test('serialization keeps no display text and clears storage when the last slot is removed', () => {
  const marks = new Map([[1, { ...first, excerpt: '电场的方向', headingText: '电磁场' }]]);
  const records = new Map([['Note.md', marks]]);
  assert.deepEqual(serializeRecords(records), [['Note.md', [[1, first]]]]);
  assert.equal(marks.get(1)?.excerpt, '电场的方向');
  marks.clear();
  assert.equal(serializeRecords(records), null);
  assert.equal(serializeRecords(new Map()), null);
});

test('a large set of bookmarks reuses gaps without imposing a palette limit', () => {
  const marks = new Map<number, typeof first>();
  assert.equal(nextBookmarkId(marks), 0);
  for (let id = 0; id < 1024; id++) marks.set(id, first);
  assert.equal(nextBookmarkId(marks), 1024);
  marks.delete(229);
  marks.delete(16);
  assert.equal(nextBookmarkId(marks), 16);
});
