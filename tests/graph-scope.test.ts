import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildGraph, summarizeGraphFile } from '../src/core/graph';
import { cleanGraphFolders, inGraphFolders, renamedGraphFolders } from '../src/core/graph-scope';
import { indexDocument } from '../src/core/parser';
import { loadSettings } from '../src/core/settings';

const note = (path: string, text: string) => summarizeGraphFile(path, indexDocument(text));

test('folder settings canonicalize a vault selection without permitting roots or path traversal', () => {
  const raw = [null, false, {}, '', ' ', '/', '\\', 'C:\\Users\\a', '\\\\host\\share', '/absolute',
    '../book', 'book/..', './book', 'path\\..\\book', 'A/\0/B', 'X\nY',
    ' 物理/ ', '物理', '物理//实验/', '物理\\实验', 'Class Notes/Chapter 2'];
  const clean = ['物理', '物理/实验', 'Class Notes/Chapter 2'];
  assert.deepEqual(cleanGraphFolders(raw), clean);
  assert.deepEqual(cleanGraphFolders('物理'), []);
  const settings = loadSettings({ settings: { graphFolders: raw, graphSubfolders: false } });
  assert.deepEqual(settings.graphFolders, clean);
  assert.equal(settings.graphSubfolders, false);
  const saved = loadSettings(JSON.parse(JSON.stringify({ settings })));
  assert.deepEqual(saved, settings);
  saved.graphFolders.push('other');
  assert.deepEqual(settings.graphFolders, clean);
  const invalid = loadSettings({ settings: { graphFolders: 1, graphSubfolders: 'false' } });
  assert.equal(invalid.graphFolders.length, 0);
  assert.equal(invalid.graphSubfolders, true);
  invalid.graphFolders.push('other');
  assert.deepEqual(loadSettings(null).graphFolders, []);
});

test('selection matches complete path segments and allows distinct explicitly selected subfolders', () => {
  const folders = ['物理', '物理/实验', '教材/数学'];
  for (const path of ['物理/1.md', '物理/实验/2.md', '教材/数学/3.md']) {
    assert.equal(inGraphFolders(path, folders, false), true);
    assert.equal(inGraphFolders(path, folders, true), true);
  }
  for (const path of ['物理/光学/4.md', '物理/实验/报告/5.md', '教材/数学/习题/6.md']) {
    assert.equal(inGraphFolders(path, folders, false), false);
    assert.equal(inGraphFolders(path, folders, true), true);
  }
  for (const path of ['物理学/1.md', '物理.md', '教材/数学史/2.md', '教材/3.md', '物理/../4.md', '教材/物理/5.md']) {
    assert.equal(inGraphFolders(path, folders, true), false);
    assert.equal(inGraphFolders(path, [], false), true);
  }
});

test('renaming a folder preserves explicit descendants and leaves similarly named paths alone', () => {
  const folders = ['A', 'A/Unit', 'AB', 'B/Unit', 'Elsewhere/A'];
  assert.deepEqual(renamedGraphFolders(folders, 'A', 'B'), ['B', 'B/Unit', 'AB', 'Elsewhere/A']);
  assert.deepEqual(renamedGraphFolders(folders, 'A/Unit', '移入/课程'), ['A', '移入/课程', 'AB', 'B/Unit', 'Elsewhere/A']);
  assert.deepEqual(renamedGraphFolders(folders, 'A', '/'), folders);
  assert.deepEqual(renamedGraphFolders(folders, 'A/Note.md', 'Other.md'), folders);
  assert.deepEqual(folders, ['A', 'A/Unit', 'AB', 'B/Unit', 'Elsewhere/A']);
});

test('fixed scope excludes unrelated sources and destinations before issue and reachability checks', () => {
  const source = note('A/Here.md', '# Start\n[[B/One#Heading]] [[Outside/Two]] [[Outside/Two#Missing]] [[Unknown]] [[B/Unloaded]]\n@{Sibling}{3}');
  const inside = note('B/One.md', '# Heading');
  const sibling = note('A/Sibling.md', '$$x\\tag{3}$$');
  const outside = note('Outside/Two.md', '[[A/Here]] @{404}\n$$ x\\tag{1} $$\n$$ y\\tag{1} $$');
  const checked: string[] = [];
  const graph = buildGraph([source, outside, inside, sibling], outside.path, (link, from) => {
    assert.equal(from, source.path);
    return link === 'Unknown' ? undefined : link + '.md';
  }, path => {
    checked.push(path);
    return true;
  }, undefined, path => inGraphFolders(path, ['A', 'B'], true));
  assert.deepEqual(graph.notes.map(n => n.path), [source.path, inside.path, sibling.path]);
  assert.deepEqual(graph.edges.map(e => e.target.note.path), [inside.path, sibling.path]);
  assert.deepEqual(graph.issues.map(issue => [issue.kind, issue.raw]), [['missing', '[[Unknown]]']]);
  assert.deepEqual(checked, ['B/Unloaded.md']);
  assert.deepEqual([...graph.unchecked], checked);
});

test('fixed scope can be empty and retains isolated errors but never falls back to the active note', () => {
  const idle = note('A/Idle.md', '[[B/Other]]');
  const broken = note('A/Broken.md', '@{missing}');
  const build = (files: typeof idle[], include?: (path: string) => boolean) =>
    buildGraph(files, idle.path, link => link + '.md', () => true, undefined, include);
  const onlyA = (path: string) => inGraphFolders(path, ['A'], false);
  assert.equal(build([idle]).notes[0].path, idle.path);
  assert.equal(build([idle], onlyA).notes.length, 0);
  assert.deepEqual(build([idle, broken], onlyA).notes.map(n => n.path), [broken.path]);
  assert.equal(build([idle, broken], () => false).nodes.length, 0);
});
