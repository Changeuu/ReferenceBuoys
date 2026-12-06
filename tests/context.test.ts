import { test } from 'node:test';
import assert from 'node:assert/strict';
import { indexDocument } from '../src/core/parser';
import { contextMarkdown, contextPage } from '../src/core/context';
import type { DocumentIndex, Span } from '../src/core/model';

const target = '$$ x=1 \\tag{target} $$';
const text = (index: DocumentIndex, span: Span | undefined) => span ? index.source.slice(span.from, span.to) : '';

function traverse(index: DocumentIndex, edge: number, direction: 'before' | 'after'): Span[] {
  const pages: Span[] = [];
  for (let remaining = 200; remaining > 0; remaining--) {
    const page = contextPage(index, edge, direction);
    if (!page) return direction === 'before' ? pages.reverse() : pages;
    assert.ok(page.from >= 0 && page.to <= index.source.length && page.from < page.to);
    if (direction === 'before') {
      assert.ok(page.to <= edge); assert.ok(page.from < edge); edge = page.from;
    } else {
      assert.ok(page.from >= edge); assert.ok(page.to > edge); edge = page.to;
    }
    pages.push(page);
  }
  assert.fail('pagination did not reach the note boundary');
}

test('long traversal reaches both note limits across headings without repeating the target', () => {
  const before = Array.from({ length: 35 }, (_, i) => `## Earlier ${i}\n\nBefore paragraph ${i}`).join('\n\n');
  const after = Array.from({ length: 35 }, (_, i) => `### Later ${i}\n\nAfter paragraph ${i}`).join('\n\n');
  const index = indexDocument(`${before}\n\n${target}\n\n${after}`), original = index.targets[0];
  const preceding = traverse(index, original.from, 'before'), following = traverse(index, original.to, 'after');
  assert.ok(preceding.length > 10 && following.length > 10);
  assert.equal(preceding.map(span => text(index, span)).join(''), `${before}\n\n`);
  assert.equal(following.map(span => text(index, span)).join(''), `\n\n${after}`);
  assert.equal(contextPage(index, 0, 'before'), undefined);
  assert.equal(contextPage(index, index.source.length, 'after'), undefined);
});

test('ordinary prose can be paged from arbitrary positions inside its paragraph', () => {
  const source = 'Earlier text\n\nA paragraph with the selected material in its middle and more prose.\n\nLater text';
  const index = indexDocument(source), from = source.indexOf('selected'), to = from + 'selected material'.length;
  assert.equal(traverse(index, from, 'before').map(span => text(index, span)).join(''), source.slice(0, from));
  assert.equal(traverse(index, to, 'after').map(span => text(index, span)).join(''), source.slice(to));
});

test('pages retain complete adjacent math and code blocks, even without blank separators', () => {
  const math = '$$\n\\begin{aligned}\na&=b\\\\\n\nc&=d\n\\end{aligned}\n$$';
  const code = '```tex\na=b\n\nc=d\n```';
  const index = indexDocument(`说明\n${math}\n${code}\n${target}\n${math}\n所以成立`), original = index.targets[0];
  const before = text(index, contextPage(index, original.from, 'before'));
  const after = text(index, contextPage(index, original.to, 'after'));
  assert.ok(before.includes(math) && before.includes(code));
  assert.ok(after.includes(math) && after.includes('所以成立'));
  assert.ok(!before.includes(target) && !after.includes(target));
});

test('a character budget never truncates one large formula, code block, callout, loose list or table', () => {
  const row = 'very long explanatory content '.repeat(25).trimEnd();
  const blocks = [
    `$$\n${'x+'.repeat(1800)}1\n$$`,
    `~~~text\n${row}\n\n${row}\n${row}\n${row}\n~~~`,
    `> [!note] A callout\n> ${row}\n>\n> ${row}\n>\n> ${row}\n> ${row}`,
    `- ${row}\n\n- ${row}\n\n  Continued item\n\n- ${row}\n\n- ${row}`,
    `| A | B |\n| --- | --- |\n${Array.from({ length: 5 }, () => `| ${row} | yes |`).join('\n')}`,
    `    ${row}\n\n    ${row}\n\n    ${row}\n    ${row}`
  ];
  for (const block of blocks) {
    const index = indexDocument(`Before\n\n${block}\n\n${target}\n\n${block}\n\nAfter`), original = index.targets[0];
    assert.equal(text(index, contextPage(index, original.from, 'before')).replace(/^\n+|\n+$/g, ''), block, block.slice(0, 60));
    assert.equal(text(index, contextPage(index, original.to, 'after')).replace(/^\n+|\n+$/g, ''), block, block.slice(0, 60));
  }
});

test('figure and table caption markers stay attached when blank lines separate them', () => {
  const figure = '![[field.png]]\n\n@#fig{1.1} Caption';
  const table = '| A | B |\n| --- | --- |\n| 1 | 2 |\n\n@#tab{2.1} Table caption';
  const index = indexDocument([figure, 'P1', 'P2', 'P3', 'P4', table, target].join('\n\n'));
  const pages = traverse(index, 0, 'after').map(span => text(index, span));
  assert.ok(pages.some(page => page.includes(figure)));
  assert.ok(pages.some(page => page.includes(table)));
  assert.equal(pages.join(''), index.source);
});

test('quoted display math with blank quoted lines stays inside one complete callout', () => {
  const callout = '> [!theorem] Result\n> Before\n>\n> $$\n> a=b\\\\\n>\n> c=d\n> $$\n>\n> After';
  const index = indexDocument(`P1\n\nP2\n\nP3\n\nP4\n\n${callout}\n\nP5`);
  const pages = traverse(index, 0, 'after').map(span => text(index, span));
  assert.ok(pages.some(page => page.includes(callout)));
  assert.equal(pages.join(''), index.source);
});

test('Windows line endings, heading boundaries and a fence ending exactly at EOF remain intact', () => {
  const code = '```tex\r\na=b\r\n\r\nc=d\r\n```';
  const math = '$$\r\na=b\r\n\r\nc=d\r\n$$';
  const index = indexDocument(`# Heading\r\n\r\n${math}\r\n${target}\r\n${code}`), original = index.targets[0];
  assert.equal(text(index, contextPage(index, original.to, 'after')), `\r\n${code}`);
  assert.ok(text(index, contextPage(index, original.from, 'before')).includes(math));
  assert.equal(traverse(index, 0, 'after').map(span => text(index, span)).join(''), index.source);
});

test('YAML and unfinished display math never enter pages or block traversal of real prose', () => {
  const yaml = '---\r\ntitle: Example\r\n---\r\n';
  const index = indexDocument(`${yaml}# Heading\r\n\r\n${target}\r\n\r\n所以\r\n\r\n$$\r\nx=`), original = index.targets[0];
  assert.equal(text(index, contextPage(index, original.from, 'before')).trim(), '# Heading');
  assert.equal(text(index, contextPage(index, original.to, 'after')).trim(), '所以');
  const all = traverse(index, 0, 'after').map(span => text(index, span)).join('');
  assert.ok(!all.includes('title:') && !all.includes('$$\r\nx='));
  assert.equal(contextPage(index, yaml.length, 'before'), undefined);
  assert.equal(contextPage(indexDocument('---\ntitle: unfinished'), 0, 'after'), undefined);
});

test('starting inside math or fenced code skips its broken fragment while continuing nearby prose', () => {
  for (const block of ['$$\na=b\n$$', '```tex\na=b\n```']) {
    const source = `Before\n\n${block}\n\nAfter`, index = indexDocument(source), edge = source.indexOf('a=b') + 1;
    assert.equal(text(index, contextPage(index, edge, 'before')).trim(), 'Before');
    assert.equal(text(index, contextPage(index, edge, 'after')).trim(), 'After');
  }
});

test('empty and whitespace-only notes produce no pages; out-of-range finite edges clamp safely', () => {
  for (const source of ['', ' \n\r\n\t ']) {
    const index = indexDocument(source);
    assert.equal(contextPage(index, 0, 'after'), undefined);
    assert.equal(contextPage(index, source.length, 'before'), undefined);
  }
  const index = indexDocument('Text');
  assert.deepEqual(contextPage(index, -100, 'after'), { from: 0, to: 4 });
  assert.deepEqual(contextPage(index, 100, 'before'), { from: 0, to: 4 });
  assert.equal(contextPage(index, NaN, 'after'), undefined);
});

test('renderable context replaces only real numbered references while preserving native links and literals', () => {
  const source = [
    '由 @{1.1.Gauss}、@fig{第二章}{2.1}、@def{3} 可知 [[另篇#标题|章节]]。',
    '![[picture.png]]\n@#fig{2.1} 图片说明',
    '`@{literal}`', '```md\n@fig{literal}\n```', '$\\text{@{literal}}$',
    '<!-- @{hidden} -->', '%% @tab{hidden} %%', '\\@{escaped}'
  ].join('\n\n');
  const index = indexDocument(source), result = contextMarkdown(index, { from: 0, to: source.length });
  assert.ok(result.startsWith('由 （式 1.1.Gauss）、（图 2.1）、（定义 3） 可知 [[另篇#标题|章节]]。'));
  assert.ok(result.includes('![[picture.png]]\n图 2.1 图片说明'));
  for (const literal of ['`@{literal}`', '```md\n@fig{literal}\n```', '$\\text{@{literal}}$',
    '<!-- @{hidden} -->', '%% @tab{hidden} %%', '\\@{escaped}']) assert.ok(result.includes(literal), literal);
});

test('context text respects page bounds and keeps punctuation inside manual labels literal', () => {
  const source = 'First @{a} then @{A_B} and @tab{last}.';
  const index = indexDocument(source), from = source.indexOf('then'), to = source.indexOf(' and');
  assert.equal(contextMarkdown(index, { from, to }), 'then （式 A\\_B）');
  const partial = { from: source.indexOf('{a'), to: source.indexOf(' then') };
  assert.equal(contextMarkdown(index, partial), source.slice(partial.from, partial.to));
});
