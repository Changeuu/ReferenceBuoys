import test from 'node:test';
import assert from 'node:assert/strict';
import { indexDocument } from '../src/core/parser';
import { targetKey } from '../src/core/model';
import { mentionsInDocument, queryFormulaMentions, type FormulaMentionSource, type FormulaMentionTarget } from '../src/core/formula-mentions';

const path = 'Physics/定义.md', key = targetKey('equation', '1.1.b');
const definition = '# 定义\n\n前文 @{1.1.b}。\n\n$$E=mc^2\\tag{1.1.b}$$\n\n后文 @{定义}{1.1.b}。';
const targetFor = (source = definition): FormulaMentionTarget => ({ path, key, label: '1.1.b', from: indexDocument(source).byKey.get(key)![0].from });
function hostFor(entries: Record<string, string>, siblings = Object.keys(entries)) {
  const reads: string[] = [], enumerations: string[] = [];
  const host: FormulaMentionSource = {
    async getIndex(path) { reads.push(path); return entries[path] === undefined ? undefined : indexDocument(entries[path]); },
    siblingMarkdownPaths(target) { enumerations.push(target); return siblings; },
  };
  return { host, reads, enumerations };
}

test('formula mentions retain exact offsets, source order and zero-based line numbers, excluding literals and other kinds', () => {
  const source = definition + '\n\n`@{1.1.b}` @fig{1.1.b} @{其他}{1.1.b}\n\n```md\n@{1.1.b}\n```\n\n$$x\\text{@{1.1.b}}$$';
  const mentions = mentionsInDocument(indexDocument(source), path, targetFor(source));
  assert.deepEqual(mentions.map(m => [m.raw, m.line]), [['@{1.1.b}', 2], ['@{定义}{1.1.b}', 6]]);
  assert.deepEqual(mentions.map(m => source.slice(m.from, m.to)), mentions.map(m => m.raw));
  assert.equal(mentions[0].excerpt, '前文 @{1.1.b}。');
  assert.ok(mentions.every(m => m.targetPath === path && m.targetFrom === targetFor(source).from));
});

test('the default reads only the definition and its known sibling source without folder enumeration', async () => {
  const setup = hostFor({ [path]: definition, 'Physics/来源.md': '这是 @{定义}{1.1.b}。本篇 @{1.1.b} 不属于定义。', 'Physics/其他.md': '@{定义}{1.1.b}' });
  const result = await queryFormulaMentions(setup.host, targetFor(), 'note', 'Physics/来源.md');
  assert.deepEqual(result.mentions.map(m => m.path), [path, path, 'Physics/来源.md']);
  assert.deepEqual(setup.reads, [path, 'Physics/来源.md']); assert.deepEqual(setup.enumerations, []);
});

test('folder scope ignores other folders and descendants before reading and never confuses bare or differently qualified same numbers', async () => {
  const setup = hostFor({
    [path]: definition,
    'Physics/来源.md': '@{定义}{1.1.b}',
    'Physics/其他.md': '@{1.1.b} @{另一个}{1.1.b} @{定义.md}{1.1.b}',
    'Physics/sub/子篇.md': '@{定义}{1.1.b}',
    'Other/外篇.md': '@{定义}{1.1.b}',
    'Physics/image.png': '@{定义}{1.1.b}',
  });
  const result = await queryFormulaMentions(setup.host, targetFor(), 'folder', 'Physics/来源.md');
  assert.deepEqual(result.mentions.map(m => m.raw), ['@{1.1.b}', '@{定义}{1.1.b}', '@{定义}{1.1.b}', '@{定义.md}{1.1.b}']);
  assert.deepEqual(new Set(setup.reads), new Set([path, 'Physics/来源.md', 'Physics/其他.md']));
  assert.deepEqual(setup.enumerations, [path]);
});

test('duplicate formula numbers show a warning flag while preserving references that specify only the number', async () => {
  const source = definition + '\n\n$$F=ma\\tag{1.1.b}$$';
  const setup = hostFor({ [path]: source });
  const result = await queryFormulaMentions(setup.host, targetFor(source));
  assert.equal(result.ambiguous, true); assert.equal(result.state, 'ready'); assert.equal(result.mentions.length, 2);
});

test('missing and moved definitions are detected before source or folder reads', async () => {
  const missing = hostFor({ [path]: 'No formula', 'Physics/来源.md': '@{定义}{1.1.b}' });
  assert.equal((await queryFormulaMentions(missing.host, targetFor(), 'folder', 'Physics/来源.md')).state, 'missing');
  assert.deepEqual(missing.reads, [path]); assert.deepEqual(missing.enumerations, []);
  const moved = hostFor({ [path]: '\n' + definition });
  assert.equal((await queryFormulaMentions(moved.host, targetFor(), 'folder')).state, 'changed');
  assert.deepEqual(moved.enumerations, []);
});

test('cancellation after an awaited definition never starts a sibling enumeration or another read', async () => {
  const abort = new AbortController();
  let resume!: () => void;
  const reads: string[] = [];
  const host: FormulaMentionSource = {
    async getIndex(file) { reads.push(file); await new Promise<void>(resolve => { resume = resolve; }); return indexDocument(definition); },
    siblingMarkdownPaths() { throw new Error('must not enumerate after cancellation'); },
  };
  const pending = queryFormulaMentions(host, targetFor(), 'folder', 'Physics/来源.md', abort.signal);
  abort.abort(); resume();
  await assert.rejects(pending, { name: 'AbortError' }); assert.deepEqual(reads, [path]);
});

test('an unreadable sibling does not discard valid results and an outside source is never read by default', async () => {
  const setup = hostFor({ [path]: definition }, [path, 'Physics/不存在.md']);
  const local = await queryFormulaMentions(setup.host, targetFor(), 'note', 'Other/来源.md');
  assert.equal(local.mentions.length, 2); assert.deepEqual(setup.reads, [path]);
  const folder = await queryFormulaMentions(setup.host, targetFor(), 'folder');
  assert.equal(folder.mentions.length, 2); assert.deepEqual(folder.unreadablePaths, ['Physics/不存在.md']);
});
