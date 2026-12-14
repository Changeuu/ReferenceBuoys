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

test('reverse lookup keeps all six kinds with the same label separate in local and sibling notes', async () => {
  const refs = ['@{1.1.b}', '@fig{1.1.b}', '@tab{1.1.b}', '@add{1.1.b}', '@def{1.1.b}', '@thm{1.1.b}'];
  const siblingRefs = refs.map(raw => raw.replace('{', '{定义}{'));
  const source = [
    '$$x=1\\tag{1.1.b}$$', '![[field.png]]\n@#fig{1.1.b} 场线',
    '| a | b |\n| --- | --- |\n| 1 | 2 |\n@#tab{1.1.b} 参数',
    '补充内容。\n@#add{1.1.b}', '定义内容。\n@#def{1.1.b}', '定理内容。\n@#thm{1.1.b}', refs.join(' '),
  ].join('\n\n');
  const sibling = 'Physics/来源.md';
  const setup = hostFor({ [path]: source, [sibling]: [...refs, ...siblingRefs].join(' ') });
  const index = indexDocument(source);
  assert.equal(index.targets.length, 6);
  for (const [i, raw] of refs.entries()) {
    const key = index.references.find(r => !r.definition && source.slice(r.from, r.to) === raw)!.key;
    const target = index.byKey.get(key)![0];
    const result = await queryFormulaMentions(setup.host, { path, key, from: target.from, label: target.label }, 'folder');
    assert.equal(result.ambiguous, false);
    assert.deepEqual(result.mentions.map(m => [m.path, m.raw]), [[path, raw], [sibling, siblingRefs[i]]]);
  }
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

test('excerpt boundaries preserve complete inline and display math on either side and mark only the exact occurrence', () => {
  const math = '\\frac{\\partial\\Psi}{\\partial t}' + '+\\alpha'.repeat(26);
  const note = [
    '$$E=1\\tag{1.1.b}$$', '# 章', '### 三级小节', '前'.repeat(120) + '$' + math + '$ @{1.1.b} $$' + math + '$$' + '后'.repeat(200),
    '二级标题', '---', '第一处 @{1.1.b}，第二处 @{1.1.b}。', '%%隐私内容%% @{1.1.b}。',
  ].join('\r\n');
  const hits = mentionsInDocument(indexDocument(note), path, targetFor(note));
  assert.deepEqual(hits.map(hit => hit.heading), ['三级小节', '二级标题', '二级标题', '二级标题']);
  assert.deepEqual(hits[0].parts!.filter(p => p.kind === 'math' || p.kind === 'display'),
    [{ kind: 'math', text: math }, { kind: 'display', text: math }]);
  assert.deepEqual(hits.slice(1, 3).map(hit => hit.parts!.filter(p => p.kind !== 'text').map(p => p.kind)),
    [['hit', 'reference'], ['reference', 'hit']]);
  assert.equal(hits[3].parts!.some(part => part.text.includes('隐私内容')), false);
  assert.ok(hits.every(hit => hit.parts!.filter(p => p.kind === 'hit').length === 1));
});

test('oversized formulas and multiline block tails are omitted intact while the active reference stays readable', () => {
  const note = '$$E=1\\tag{1.1.b}$$\n\n$$\n' + 'z'.repeat(3000) + '$$ @{1.1.b} $' + 'x'.repeat(2500) + '$';
  const [hit] = mentionsInDocument(indexDocument(note), path, targetFor(note));
  assert.equal(hit.excerpt, '…@{1.1.b}…');
  assert.equal(hit.parts!.some(p => /z|x|\$/.test(p.text)), false);
});
