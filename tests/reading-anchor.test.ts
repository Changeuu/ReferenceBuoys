import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeReadingAnchor, parseReadingAnchor, resolveReadingAnchor } from '../src/core/reading-anchor';

test('persistent coordinates survive a CRLF round trip without saving note text', () => {
  const source = '# 光学实验\r\n\r\n测量前准备\r\n\r\n测量时的注意事项。'.concat('观察光强。'.repeat(800));
  const mark = makeReadingAnchor(source, 4, 1512);
  const raw = JSON.stringify(mark);
  assert.ok(raw.length < 300);
  assert.doesNotMatch(raw, /光|测|观察/);
  const restored = parseReadingAnchor(JSON.parse(raw));
  assert.deepEqual(restored, mark);
  assert.deepEqual(resolveReadingAnchor(source.replaceAll('\r', ''), restored!),
    { line: 4, ch: 1512, approximate: false });
});

test('a bookmark follows a large insertion and a deletion above it', () => {
  const note = '标题\n上文\n待续的地方\n\n下文';
  const mark = makeReadingAnchor(note, 2, 3);
  assert.deepEqual(resolveReadingAnchor('插入\n'.repeat(3500) + note, mark),
    { line: 3502, ch: 3, approximate: false });
  assert.deepEqual(resolveReadingAnchor(note.slice(6), mark), { line: 0, ch: 3, approximate: false });
});

test('repeated lines use neighboring context even if the wrong match is closer', () => {
  const first = '上文甲\n\n利用高斯定理\n\n下文甲\n';
  const second = '上文乙\n\n利用高斯定理\n\n下文乙';
  const mark = makeReadingAnchor(first + second, 7, 1);
  assert.deepEqual(resolveReadingAnchor('前言\n'.repeat(5) + first + second, mark),
    { line: 12, ch: 1, approximate: false });
});

test('the enclosing heading disambiguates even identical local context', () => {
  const content = '\n甲\n乙\n代入下式\n丙\n丁\n';
  const note = '# 第一章' + content + '# 第二章' + content;
  const mark = makeReadingAnchor(note, 9);
  assert.deepEqual(resolveReadingAnchor('导言\n'.repeat(6) + note, mark),
    { line: 15, ch: 0, approximate: false });
});

test('an edited repeated sentence does not send the reader to an unrelated surviving copy', () => {
  const note = '# 起点\n上一章\n由此可得\n结论甲\n# 终点\n下一章\n由此可得\n结论乙';
  const mark = makeReadingAnchor(note, 6);
  const edited = '新增导语\n' + note.replace('由此可得\n结论乙', '重新整理得\n结论乙');
  assert.deepEqual(resolveReadingAnchor(edited, mark), { line: 7, ch: 0, approximate: true });
});

test('a changed line between the original neighbors remains a nearby, uncertain match', () => {
  const mark = makeReadingAnchor('原段\n波动方程\n下一段', 1, 2);
  assert.deepEqual(resolveReadingAnchor('序言\n'.repeat(13) + '原段\n波动微分方程\n下一段', mark),
    { line: 14, ch: 2, approximate: true });
});

test('a local fingerprint recovers the column when a long line gets split or prefixed', () => {
  const head = '旧的开头。'.repeat(30);
  const body = '边界条件决定了积分常数的取值，接着代入上式，再利用电荷守恒计算电通量。';
  const mark = makeReadingAnchor(head + body, 0, head.length + 17);
  assert.deepEqual(resolveReadingAnchor(head + '\n补充。' + body, mark),
    { line: 1, ch: 20, approximate: true });
  assert.deepEqual(resolveReadingAnchor('新段首' + head + body, mark),
    { line: 0, ch: head.length + 20, approximate: true });
});

test('deleted content, empty notes and invalid positions fall back to bounded coordinates', () => {
  const mark = makeReadingAnchor('第一段\n第二段\n第三段\n第四段', 999, 999);
  assert.equal(mark.line, 3);
  assert.equal(mark.ch, 3);
  assert.deepEqual(resolveReadingAnchor('余\n末', mark), { line: 1, ch: 1, approximate: true });
  assert.deepEqual(resolveReadingAnchor('', mark), { line: 0, ch: 0, approximate: true });
  assert.equal(makeReadingAnchor('📖推导', NaN, 1).ch, 0);
  assert.equal(makeReadingAnchor('', Infinity, -1).line, 0);
});

test('corrupted synced data is rejected and unknown fields are not retained', () => {
  const mark = makeReadingAnchor('# 第一章\n原文\n后文', 1);
  for (const raw of [null, [], {}, { ...mark, line: -2 }, { ...mark, ch: NaN },
    { ...mark, hash: 'text' }, { ...mark, ch: 99 }, { ...mark, near: new Array(500) },
    { ...mark, near: [[0, 1]] }, { ...mark, near: [[-500, 1]] }, { ...mark, heading: ['a', 8] },
    { ...mark, size: 250, sample: 'text' }, { ...mark, sample: [] }, { ...mark, repeated: {} }]) {
    assert.equal(parseReadingAnchor(raw), undefined);
  }
  assert.deepEqual(parseReadingAnchor({ ...mark, note: 'private' }), mark);
});
