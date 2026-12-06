import { test } from 'node:test';
import assert from 'node:assert/strict';
import { numberedReferencePath } from '../src/folder-references';
import { validReferenceNoteName } from '../src/core/model';

test('unqualified numbered references resolve only their source note', () => {
  assert.equal(numberedReferencePath('Physics/第三章.md'), 'Physics/第三章.md');
  assert.equal(numberedReferencePath('第三章.md'), '第三章.md');
});

test('qualified references construct one exact same-folder Markdown path', () => {
  assert.equal(numberedReferencePath('Physics/第三章.md', '第二章'), 'Physics/第二章.md');
  assert.equal(numberedReferencePath('Physics/第三章.md', '第二章.md'), 'Physics/第二章.md');
  assert.equal(numberedReferencePath('第三章.md', '第二章'), '第二章.md');
  assert.equal(numberedReferencePath('Physics/第三章.md', '第三章'), 'Physics/第三章.md');
});

test('filenames retain case, internal spaces, Unicode and literal dots or percent signs', () => {
  for (const [name, expected] of [
    ['Chapter 2 – Gauss', 'Chapter 2 – Gauss.md'], ['Chapter 2.MD', 'Chapter 2.MD'],
    ['Chapter.2', 'Chapter.2.md'], ['notes.md.md', 'notes.md.md'],
    ['%2E%2E%2FChapter', '%2E%2E%2FChapter.md'], ['笔记（补充）', '笔记（补充）.md']
  ]) {
    assert.equal(numberedReferencePath('Book/3.md', name), `Book/${expected}`);
  }
});

test('paths, traversal, ambiguous whitespace and invalid filenames never resolve', () => {
  for (const name of ['', '.', '..', '../第二章', './第二章', 'sub/第二章', 'sub\\第二章', '\\第二章',
    '/第二章', 'C:\\第二章', ' 第二章', '第二章 ', '第二章.', '第二章\n', '第二章\0',
    '第二章{1}', '第二章}', '第二章?', '第二章*', '第二章|其他', '<第二章>', '第二章"', 'a'.repeat(256)]) {
    assert.equal(validReferenceNoteName(name), false, name);
    assert.equal(numberedReferencePath('Book/3.md', name), undefined, name);
  }
});
